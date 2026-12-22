import { describe, expect, it } from 'bun:test';
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  combinedDecisionLength,
  MAX_COMBINED_DECISION_CHARS,
  RepoIndexRoutes,
} from '../../../src/services/worker/http/routes/RepoIndexRoutes.js';
import { canUpdateAsDecision, combinedDecisionChars } from '../../../src/ui/viewer/components/RepoIndexPage.js';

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
  it('returns unenrolled state by default, blocks foreign browser reads, and reports upgradeRequired for legacy runners', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-routes-off-')));
    const homeDir = join(tmp, 'home');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });
    try {
      await withApp(homeDir, async (base) => {
        const res = await fetch(`${base}/api/repo-index/state`);
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const body = await res.json() as { enabled: boolean; upgradeRequired: boolean; checkouts: unknown[] };
        expect(body.enabled).toBe(false);
        expect(body.upgradeRequired).toBe(false);
        expect(body.checkouts).toEqual([]);

        // Another localhost page must be blocked from reading state (403)
        const foreignOrigin = await fetch(`${base}/api/repo-index/state`, {
          headers: { Origin: 'http://localhost:3000' },
        });
        expect(foreignOrigin.status).toBe(403);

        const foreignReferer = await fetch(`${base}/api/repo-index/state`, {
          headers: { Referer: 'http://localhost:3000/dashboard' },
        });
        expect(foreignReferer.status).toBe(403);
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

  it('serves state, validates combined decision length, blocks foreign reads/writes, and surfaces runner failures as 503', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-routes-stub-')));
    const homeDir = join(tmp, 'home');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    const marker = join(tmp, 'runner-called');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });

    const runner = join(tmp, 'stub-ri.sh');
    writeFileSync(runner, [
      '#!/bin/sh',
      'if [ "$1" = repo-index ] && [ "$2" = state ]; then',
      `  printf '%s' '{"enabled":true,"folders":["/tmp/demo"],"recall":true,"paused":false,"watch":false,"watcherRunning":false,"capabilities":["recall","trace","ui"],"checkouts":[{"root":"/tmp/demo","name":"demo","fileCount":2,"files":["src/retry.ts"],"decisionCount":0,"decisionsTruncated":false,"decisions":[]}]}'`,
      '  exit 0',
      'fi',
      'if [ "$1" = repo-index ] && [ "$2" = decision ] && [ "$3" = --json-request ]; then',
      `  echo ran > "${marker}"`,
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
        // Same-origin state read succeeds; foreign browser read is rejected
        const stateRes = await fetch(`${base}/api/repo-index/state`, { headers: { Origin: base } });
        expect(stateRes.status).toBe(200);
        const state = await stateRes.json() as { enabled: boolean; checkouts: Array<{ name: string }> };
        expect(state.enabled).toBe(true);
        expect(state.checkouts[0]?.name).toBe('demo');

        const foreignState = await fetch(`${base}/api/repo-index/state`, {
          headers: { Origin: 'http://127.0.0.1:9999' },
        });
        expect(foreignState.status).toBe(403);

        // Three 80-char fields exceed 220 combined chars (246 > 220) and must fail schema validation before spawning runner
        const eighty = 'a'.repeat(80);
        expect(combinedDecisionLength({ approach: eighty, reason: eighty, evidence: eighty })).toBeGreaterThan(MAX_COMBINED_DECISION_CHARS);
        expect(combinedDecisionChars(eighty, eighty, eighty)).toBe(246);
        const tooLong = await fetch(`${base}/api/repo-index/decisions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({
            root: '/tmp/demo',
            path: 'src/retry.ts',
            approach: eighty,
            reason: eighty,
            evidence: eighty,
          }),
        });
        expect(tooLong.status).toBe(400);
        expect(existsSync(marker)).toBe(false);

        // Foreign localhost Origin write must be rejected with 403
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

      // Runner failure must surface as 503 error, never as an empty workspace
      const failingRunner = join(tmp, 'fail-ri.sh');
      writeFileSync(failingRunner, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      chmodSync(failingRunner, 0o700);
      writeFileSync(wsPath, JSON.stringify({
        runner: failingRunner,
        folders: ['/tmp/demo'],
        recall: true,
        watch: false,
        capabilities: ['recall', 'trace', 'ui'],
      }), { mode: 0o600 });

      await withApp(homeDir, async (base) => {
        const failed = await fetch(`${base}/api/repo-index/state`, { headers: { Origin: base } });
        expect(failed.status).toBe(503);
        const errBody = await failed.json() as { error: string };
        expect(errBody.error).toContain('Could not read');
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('only offers Update decision for decision entries so failures cannot be promoted to rules', () => {
    expect(canUpdateAsDecision({ kind: 'decision' })).toBe(true);
    expect(canUpdateAsDecision({ kind: 'failure' })).toBe(false);
    expect(canUpdateAsDecision({ kind: 'success' })).toBe(false);
  });
});
