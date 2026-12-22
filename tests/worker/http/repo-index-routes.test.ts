import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';
import {
  buildDecisionCandidates,
  combinedDecisionLength,
  MAX_COMBINED_DECISION_CHARS,
  RepoIndexRoutes,
  type RepoIndexDecisionCandidate,
} from '../../../src/services/worker/http/routes/RepoIndexRoutes.js';
import { canUpdateAsDecision, combinedDecisionChars } from '../../../src/ui/viewer/components/RepoIndexPage.js';

async function withApp(
  options: { homeDir: string; dbManager?: DatabaseManager },
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  new RepoIndexRoutes(options).setupRoutes(app);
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
      await withApp({ homeDir }, async (base) => {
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

      await withApp({ homeDir }, async (base) => {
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
      await withApp({ homeDir }, async (base) => {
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

      await withApp({ homeDir }, async (base) => {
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

  it('uses repo-index-input instead of mem-select on text inputs so they do not render dropdown arrows', () => {
    const source = readFileSync(
      join(import.meta.dir, '../../../src/ui/viewer/components/RepoIndexPage.tsx'),
      'utf8',
    );
    const inputTags = source.match(/<input\b[\s\S]*?\/>/g) ?? [];
    expect(inputTags.length).toBeGreaterThanOrEqual(5);
    for (const tag of inputTags) {
      expect(tag).not.toContain('mem-select');
    }
  });

  it('serves filtered Memory decision candidates for an enrolled checkout and blocks foreign browser reads', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-cand-')));
    const homeDir = join(tmp, 'home');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    const repo = join(tmp, 'billing-demo');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'ledger.ts'), 'export function writeLedger() { return 1; }\n');
    writeFileSync(join(repo, 'src', 'retry.ts'), 'export function retryTask() { return 2; }\n');
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');
    const outside = join(tmp, 'outside.ts');
    writeFileSync(outside, 'export const leaked = true;\n');
    symlinkSync(outside, join(repo, 'src', 'linked.ts'));

    // Build an in-memory observations table mimicking SessionStore
    const sqlite = new Database(':memory:');
    sqlite.run(`
      CREATE TABLE observations (
        id INTEGER PRIMARY KEY,
        project TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT,
        subtitle TEXT,
        facts TEXT,
        files_modified TEXT,
        files_read TEXT,
        created_at_epoch INTEGER
      )
    `);
    const insert = sqlite.prepare(
      'INSERT INTO observations (id, project, type, title, subtitle, facts, files_modified, files_read, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    // Eligible candidate (should appear and fit within 220 combined chars)
    insert.run(
      101,
      'billing-demo',
      'decision',
      'Store ledger amounts strictly in integer cents',
      'Avoids floating point rounding drift during settlement',
      null,
      JSON.stringify([join(repo, 'src', 'ledger.ts')]),
      null,
      1766300000,
    );
    // Already-promoted current decision (should be deduplicated out)
    insert.run(
      102,
      'billing-demo',
      'decision',
      'Cap retry backoff at five seconds',
      'Prevents cascading worker timeouts',
      null,
      JSON.stringify(['src/retry.ts']),
      null,
      1766290000,
    );
    // Private text containing URL/email (must be skipped)
    insert.run(
      103,
      'billing-demo',
      'decision',
      'Send alerts to ops@example.com via https://internal.example',
      'Private endpoint details',
      null,
      JSON.stringify(['src/ledger.ts']),
      null,
      1766280000,
    );
    // Symlinked or sensitive .env file (must be skipped)
    insert.run(
      104,
      'billing-demo',
      'decision',
      'Keep runtime environment configuration separate',
      'Avoid leaking local settings',
      null,
      JSON.stringify(['.env', 'src/linked.ts']),
      null,
      1766270000,
    );

    const dbManager = { getSessionStore: () => ({ db: sqlite }) } as unknown as DatabaseManager;

    const runner = join(tmp, 'stub-cand.sh');
    const statePayload = JSON.stringify({
      enabled: true,
      folders: [repo],
      recall: true,
      paused: false,
      watch: false,
      watcherRunning: false,
      capabilities: ['recall', 'trace', 'ui'],
      checkouts: [{
        root: repo,
        name: 'billing-demo',
        fileCount: 2,
        files: ['src/ledger.ts', 'src/retry.ts'],
        decisionCount: 1,
        decisionsTruncated: false,
        decisions: [{
          id: 1,
          path: 'src/retry.ts',
          kind: 'decision',
          approach: 'Cap retry backoff at five seconds',
          reason: 'Prevents cascading worker timeouts',
          evidence: 'Load test signoff',
          share: true,
          date: '2025-12-21',
          status: 'current',
        }],
      }],
    });
    writeFileSync(runner, [
      '#!/bin/sh',
      'if [ "$1" = repo-index ] && [ "$2" = state ]; then',
      `  printf '%s' '${statePayload.replace(/'/g, "'\\''")}'`,
      '  exit 0',
      'fi',
      'exit 1',
    ].join('\n'), { mode: 0o700 });
    chmodSync(runner, 0o700);

    const wsPath = join(riDir, 'workspace.json');
    writeFileSync(wsPath, JSON.stringify({
      runner,
      folders: [repo],
      recall: true,
      watch: false,
      capabilities: ['recall', 'trace', 'ui'],
    }), { mode: 0o600 });
    chmodSync(wsPath, 0o600);

    try {
      await withApp({ homeDir, dbManager }, async (base) => {
        // Foreign browser read must return 403
        const foreign = await fetch(`${base}/api/repo-index/candidates?root=${encodeURIComponent(repo)}`, {
          headers: { Origin: 'http://localhost:3000' },
        });
        expect(foreign.status).toBe(403);

        // Unenrolled checkout must return 400
        const unenrolled = await fetch(`${base}/api/repo-index/candidates?root=${encodeURIComponent(tmp)}`, {
          headers: { Origin: base },
        });
        expect(unenrolled.status).toBe(400);

        // Same-origin request for enrolled checkout returns only the clean, unpromoted candidate
        const res = await fetch(`${base}/api/repo-index/candidates?root=${encodeURIComponent(repo)}`, {
          headers: { Origin: base },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const body = await res.json() as { candidates: RepoIndexDecisionCandidate[] };
        expect(body.candidates).toHaveLength(1);
        const [item] = body.candidates;
        expect(item.observationId).toBe(101);
        expect(item.path).toBe('src/ledger.ts');
        expect(item.evidence).toBe('Memory observation #101');
        expect(combinedDecisionLength(item)).toBeLessThanOrEqual(MAX_COMBINED_DECISION_CHARS);
      });

      // Pure helper bounds very long titles/subtitles cleanly inside 220 combined chars
      const bounded = buildDecisionCandidates(
        repo,
        [{
          id: 999,
          title: 'Use deterministic serialization across every single ledger settlement worker path and audit report pipeline without exception',
          subtitle: 'Ensures bit-for-bit reproducible checksums across macOS and Linux runners during nightly reconciliation checks and compliance audits',
          facts: null,
          files_modified: JSON.stringify(['src/ledger.ts']),
          files_read: null,
          created_at_epoch: 1766300000,
        }],
        [],
      );
      expect(bounded).toHaveLength(1);
      expect(combinedDecisionLength(bounded[0])).toBeLessThanOrEqual(MAX_COMBINED_DECISION_CHARS);
    } finally {
      sqlite.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
