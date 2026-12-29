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
  combinedDecisionLength,
  findGitRootBounded,
  MAX_COMBINED_DECISION_CHARS,
  RepoIndexRoutes,
  type RecentRepoCandidate,
} from '../../../src/services/worker/http/routes/RepoIndexRoutes.js';
import { canShowPinRepoRule } from '../../../src/ui/viewer/components/PinRepoRuleButton.js';
import type { RepoIndexFilteredCandidate } from '../../../src/shared/repository-recall.js';
import {
  canApproveCandidateForCheckout,
  canUpdateAsDecision,
  combinedDecisionChars,
  resolveStateRefresh,
  visibleCandidatesForCheckout,
} from '../../../src/ui/viewer/components/RepoIndexPage.js';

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

it('ranks recent repositories by session instant before limiting working directories', async () => {
  const homeDir = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-recent-repos-')));
  const db = new Database(':memory:');
  const prevExcluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
  try {
    process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = '';
    const newest = join(homeDir, 'newest');
    const older = join(homeDir, 'older');
    for (const root of [newest, older]) mkdirSync(join(root, '.git'), { recursive: true });
    db.run(`
      CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT, cwd TEXT, started_at_epoch INTEGER);
      CREATE TABLE observations (id INTEGER PRIMARY KEY, memory_session_id TEXT, project TEXT, type TEXT,
        title TEXT, subtitle TEXT, facts TEXT, files_modified TEXT, files_read TEXT, created_at_epoch INTEGER);
      INSERT INTO sdk_sessions (memory_session_id, project) VALUES ('saved', 'repo');
      INSERT INTO observations (id, memory_session_id, project, type) VALUES (1, 'saved', 'repo', 'decision');
    `);
    const session = db.prepare("INSERT INTO sdk_sessions (project, cwd, started_at_epoch) VALUES ('repo', ?, ?)");
    const now = Date.UTC(2026, 11, 1);
    session.run(newest, now / 1000);
    session.run(older, (now - 1000) / 1000);
    session.run(older, now - 2000);
    // Stale directories are discarded only after SQLite selects its 40 candidates.
    for (let i = 0; i < 39; i++) session.run(join(homeDir, 'gone-' + i), now - 3000 - i);

    const dbManager = { getSessionStore: () => ({ db }) } as unknown as DatabaseManager;
    await withApp({ homeDir, dbManager }, async base => {
      const response = await fetch(`${base}/api/repo-index/recent-repos`);
      expect(response.status).toBe(200);
      const { repos } = await response.json() as { repos: RecentRepoCandidate[] };
      expect(repos.map(repo => [repo.name, repo.lastSeenEpoch, repo.sessionCount])).toEqual([
        ['newest', now, 1],
        ['older', now - 1000, 2],
      ]);

      // With no checkout on the decision itself, its pin preview should suggest the same newest repo.
      const pin = await fetch(`${base}/api/repo-index/pin-observation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ observationId: 1 }),
      });
      expect(pin.status).toBe(200);
      expect(await pin.json()).toMatchObject({ needsEnrollment: true, repoRoot: newest });
    });
  } finally {
    if (prevExcluded === undefined) delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
    else process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = prevExcluded;
    db.close();
    rmSync(homeDir, { recursive: true, force: true });
  }
});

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

  it('binds candidates to their checkout root and reloads candidates when refreshing the same checkout', () => {
    const sampleCandidate: RepoIndexFilteredCandidate = {
      observationId: 101,
      path: 'src/ledger.ts',
      title: 'Store ledger amounts in cents',
      approach: 'Store ledger amounts in cents',
      reason: 'Avoid rounding drift',
      evidence: 'Memory observation #101',
      date: '2026-12-22',
    };

    // Finding 1: candidates from checkout A must neither display nor approve once checkout B becomes active
    expect(canApproveCandidateForCheckout('/tmp/repo-a', '/tmp/repo-a')).toBe(true);
    expect(canApproveCandidateForCheckout('/tmp/repo-a', '/tmp/repo-b')).toBe(false);
    expect(canApproveCandidateForCheckout('', '/tmp/repo-b')).toBe(false);
    expect(
      visibleCandidatesForCheckout({ root: '/tmp/repo-a', items: [sampleCandidate] }, '/tmp/repo-b'),
    ).toEqual([]);
    expect(
      visibleCandidatesForCheckout({ root: '/tmp/repo-a', items: [sampleCandidate] }, '/tmp/repo-a'),
    ).toHaveLength(1);

    // Refresh dropping the active checkout reports rootChanged so UI clears stale candidates immediately
    expect(resolveStateRefresh('/tmp/repo-a', [{ root: '/tmp/repo-b' }], true)).toEqual({
      nextRoot: '/tmp/repo-b',
      rootChanged: true,
      shouldReloadSameRootCandidates: false,
    });

    // Finding 6: Refresh keeping the same checkout triggers a candidate reload
    expect(resolveStateRefresh('/tmp/repo-a', [{ root: '/tmp/repo-a' }], true)).toEqual({
      nextRoot: '/tmp/repo-a',
      rootChanged: false,
      shouldReloadSameRootCandidates: true,
    });
    expect(resolveStateRefresh('/tmp/repo-a', [{ root: '/tmp/repo-a' }], false)).toEqual({
      nextRoot: '/tmp/repo-a',
      rootChanged: false,
      shouldReloadSameRootCandidates: false,
    });
  });

  it('serves filtered Memory decision candidates for an enrolled checkout, blocks excluded project names, and enforces indexed files and lesson text rules', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-cand-')));
    const homeDir = join(tmp, 'home');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    const repo = join(tmp, 'billing-demo');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(join(repo, 'dist'), { recursive: true });
    writeFileSync(join(repo, 'src', 'ledger.ts'), 'export function writeLedger() { return 1; }\n');
    writeFileSync(join(repo, 'src', 'retry.ts'), 'export function retryTask() { return 2; }\n');
    writeFileSync(join(repo, 'dist', 'output.js'), 'export const built = 1;\n');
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
    // Eligible candidate (lists unindexed dist/output.js before indexed src/ledger.ts)
    insert.run(
      101,
      'billing-demo',
      'decision',
      'Store ledger amounts strictly in integer cents',
      'Avoids floating point rounding drift during settlement',
      null,
      JSON.stringify(['dist/output.js', join(repo, 'src', 'ledger.ts')]),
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
    // Without normalization these 40 millisecond timestamps crowd out every seconds row.
    insert.run(100, 'billing-demo', 'decision', 'Same instant as 101', null, null, null, null, 1766300000000);
    for (let id = 1; id <= 39; id++) {
      insert.run(id, 'billing-demo', 'decision', 'Older decision', null, null, null, null, 1766260000000 + id);
    }

    const dbManager = { getSessionStore: () => ({ db: sqlite }) } as unknown as DatabaseManager;

    const runner = join(tmp, 'stub-cand.sh');
    const statePayload = JSON.stringify({
      enabled: true,
      folders: [repo],
      recall: true,
      paused: false,
      watch: false,
      watcherRunning: false,
      capabilities: ['recall', 'trace', 'ui', 'candidates'],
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
    const filterPayload = JSON.stringify({
      ok: true,
      candidates: [{
        observationId: 101,
        path: 'src/ledger.ts',
        title: 'Store ledger amounts strictly in integer cents',
        approach: 'Store ledger amounts strictly in integer cents',
        reason: 'Avoids floating point rounding drift during settlement',
        evidence: 'Memory observation #101',
        date: '2025-12-21',
      }],
    });
    writeFileSync(runner, [
      '#!/bin/sh',
      'if [ "$1" = repo-index ] && [ "$2" = state ]; then',
      `  printf '%s' '${statePayload.replace(/'/g, "'\\''")}'`,
      '  exit 0',
      'fi',
      'if [ "$1" = repo-index ] && [ "$2" = filter-candidates ] && [ "$3" = --json-request ]; then',
      '  cat > "$HOME/candidates.json"',
      `  printf '%s' '${filterPayload.replace(/'/g, "'\\''")}'`,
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
      capabilities: ['recall', 'trace', 'ui', 'candidates'],
    }), { mode: 0o600 });
    chmodSync(wsPath, 0o600);

    const prevExcluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
    const prevEnvs = process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS;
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
        const { observations } = JSON.parse(readFileSync(join(homeDir, 'candidates.json'), 'utf8')) as {
          observations: { id: number }[];
        };
        expect(observations).toHaveLength(40);
        expect(observations.slice(0, 5).map(row => row.id)).toEqual([101, 100, 102, 103, 104]);
        const body = await res.json() as { candidates: RepoIndexFilteredCandidate[]; upgradeRequired?: boolean };
        expect(body.upgradeRequired).toBe(false);
        expect(body.candidates).toHaveLength(1);
        const [item] = body.candidates;
        expect(item.observationId).toBe(101);
        expect(item.path).toBe('src/ledger.ts');
        expect(item.evidence).toBe('Memory observation #101');
        expect(combinedDecisionLength(item)).toBeLessThanOrEqual(MAX_COMBINED_DECISION_CHARS);

        // Existing `ui`-only runners without `candidates` capability must report upgradeRequired instead of empty
        writeFileSync(wsPath, JSON.stringify({
          runner,
          folders: [repo],
          recall: true,
          watch: false,
          capabilities: ['recall', 'trace', 'ui'],
        }), { mode: 0o600 });
        chmodSync(wsPath, 0o600);
        const legacyRes = await fetch(`${base}/api/repo-index/candidates?root=${encodeURIComponent(repo)}`, {
          headers: { Origin: base },
        });
        expect(legacyRes.status).toBe(200);
        const legacyBody = await legacyRes.json() as { candidates: RepoIndexFilteredCandidate[]; upgradeRequired?: boolean };
        expect(legacyBody.candidates).toEqual([]);
        expect(legacyBody.upgradeRequired).toBe(true);
        writeFileSync(wsPath, JSON.stringify({
          runner,
          folders: [repo],
          recall: true,
          watch: false,
          capabilities: ['recall', 'trace', 'ui', 'candidates'],
        }), { mode: 0o600 });
        chmodSync(wsPath, 0o600);

        // Finding 2: excluding the resolved project name (even when checkout.root does not match) blocks candidates
        process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS = JSON.stringify([
          { name: 'secret-billing', patterns: [repo] },
        ]);
        process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = 'secret-billing';
        const excludedByName = await fetch(`${base}/api/repo-index/candidates?root=${encodeURIComponent(repo)}`, {
          headers: { Origin: base },
        });
        expect(excludedByName.status).toBe(400);
      });
    } finally {
      if (prevExcluded === undefined) delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
      else process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = prevExcluded;
      if (prevEnvs === undefined) delete process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS;
      else process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS = prevEnvs;
      sqlite.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('lists recent Git repos from session history, enrolls/unenrolls cleanly, and pins decisions from the feed with explicit opt-in', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-setup-pin-')));
    const homeDir = join(tmp, 'home');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    const repoAlpha = join(tmp, 'repo-alpha');
    const repoSecret = join(tmp, 'repo-secret');
    const plainDir = join(tmp, 'not-a-repo');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });
    mkdirSync(join(repoAlpha, '.git'), { recursive: true });
    mkdirSync(join(repoAlpha, 'src'), { recursive: true });
    writeFileSync(join(repoAlpha, 'src', 'ledger.ts'), 'export function settle() { return 1; }\n');
    mkdirSync(join(repoSecret, '.git'), { recursive: true });
    mkdirSync(plainDir, { recursive: true });

    // findGitRootBounded resolves a nested subdirectory back to its Git root without scanning siblings
    expect(findGitRootBounded(join(repoAlpha, 'src'), homeDir)).toBe(repoAlpha);
    expect(findGitRootBounded(plainDir, homeDir)).toBeNull();

    // Pin button only shows on localhost for decision observations
    expect(canShowPinRepoRule({ itemType: 'observation', type: 'decision' }, true)).toBe(true);
    expect(canShowPinRepoRule({ itemType: 'observation', type: 'decision' }, false)).toBe(false);
    expect(canShowPinRepoRule({ itemType: 'observation', type: 'discovery' }, true)).toBe(false);
    expect(canShowPinRepoRule({ itemType: 'summary' }, true)).toBe(false);

    const sqlite = new Database(':memory:');
    sqlite.run(`
      CREATE TABLE sdk_sessions (
        id INTEGER PRIMARY KEY,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        cwd TEXT,
        started_at_epoch INTEGER NOT NULL
      );
      CREATE TABLE observations (
        id INTEGER PRIMARY KEY,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT,
        subtitle TEXT,
        facts TEXT,
        files_modified TEXT,
        files_read TEXT,
        created_at_epoch INTEGER
      );
    `);
    sqlite.prepare(
      'INSERT INTO sdk_sessions (id, memory_session_id, project, cwd, started_at_epoch) VALUES (?, ?, ?, ?, ?)',
    ).run(1, 'sess-a1', 'repo-alpha', join(repoAlpha, 'src'), 1766300000);
    sqlite.prepare(
      'INSERT INTO sdk_sessions (id, memory_session_id, project, cwd, started_at_epoch) VALUES (?, ?, ?, ?, ?)',
    ).run(2, 'sess-a2', 'repo-alpha', repoAlpha, 1766300500);
    sqlite.prepare(
      'INSERT INTO sdk_sessions (id, memory_session_id, project, cwd, started_at_epoch) VALUES (?, ?, ?, ?, ?)',
    ).run(3, 'sess-secret', 'repo-secret', repoSecret, 1766301000);
    sqlite.prepare(
      'INSERT INTO sdk_sessions (id, memory_session_id, project, cwd, started_at_epoch) VALUES (?, ?, ?, ?, ?)',
    ).run(4, 'sess-plain', 'not-a-repo', plainDir, 1766302000);

    sqlite.prepare(
      'INSERT INTO observations (id, memory_session_id, project, type, title, subtitle, facts, files_modified, files_read, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      501,
      'sess-a1',
      'repo-alpha',
      'decision',
      'Store ledger totals in integer cents',
      'Avoids floating point rounding drift',
      null,
      JSON.stringify(['src/ledger.ts']),
      null,
      1766300600,
    );
    sqlite.prepare(
      'INSERT INTO observations (id, memory_session_id, project, type, title, subtitle, facts, files_modified, files_read, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      502,
      'sess-a1',
      'repo-alpha',
      'discovery',
      'Not a decision observation',
      'Discovery note only',
      null,
      JSON.stringify(['src/ledger.ts']),
      null,
      1766300700,
    );

    const dbManager = { getSessionStore: () => ({ db: sqlite }) } as unknown as DatabaseManager;

    // Stateful stub runner supporting enroll, unenroll, state, filter-candidates, and decision
    const stateFile = join(tmp, 'enrolled.flag');
    const pinnedFile = join(tmp, 'pinned.flag');
    const wsPath = join(riDir, 'workspace.json');
    const runner = join(tmp, 'stub-manage.sh');
    const enrolledStateJson = JSON.stringify({
      enabled: true,
      folders: [repoAlpha],
      recall: true,
      paused: false,
      watch: true,
      watcherRunning: true,
      capabilities: ['recall', 'trace', 'ui', 'candidates', 'manage'],
      checkouts: [{
        root: repoAlpha,
        name: 'repo-alpha',
        fileCount: 1,
        files: ['src/ledger.ts'],
        decisionCount: 0,
        decisionsTruncated: false,
        decisions: [],
      }],
    });
    const filterNewJson = JSON.stringify({
      ok: true,
      candidates: [{
        observationId: 501,
        path: 'src/ledger.ts',
        title: 'Store ledger totals in integer cents',
        approach: 'Store ledger totals in integer cents',
        reason: 'Avoids floating point rounding drift',
        evidence: 'Memory observation #501',
        date: '2026-12-22',
      }],
      alreadyCurrentIds: [],
    });
    const filterPinnedJson = JSON.stringify({
      ok: true,
      candidates: [],
      alreadyCurrentIds: [501],
    });
    writeFileSync(runner, [
      '#!/bin/sh',
      'if [ "$1" = repo-index ] && [ "$2" = state ]; then',
      `  printf '%s' '${enrolledStateJson.replace(/'/g, "'\\''")}'`,
      '  exit 0',
      'fi',
      'if [ "$1" = repo-index ] && [ "$2" = enroll ] && [ "$3" = --json-request ]; then',
      '  IFS= read -r _payload || :',
      `  touch "${stateFile}"`,
      `  printf '%s' '{"runner":"${runner}","folders":["${repoAlpha}"],"recall":true,"watch":true,"capabilities":["recall","trace","ui","candidates","manage"]}' > "${wsPath}"`,
      `  chmod 600 "${wsPath}"`,
      `  printf '%s' '{"ok":true,"root":"${repoAlpha}","folders":["${repoAlpha}"],"recall":true,"watch":true,"scanned":1,"errors":0}'`,
      '  exit 0',
      'fi',
      'if [ "$1" = repo-index ] && [ "$2" = unenroll ] && [ "$3" = --json-request ]; then',
      '  IFS= read -r _payload || :',
      `  rm -f "${stateFile}" "${wsPath}"`,
      `  printf '%s' '{"ok":true,"disabled":true,"folders":[]}'`,
      '  exit 0',
      'fi',
      'if [ "$1" = repo-index ] && [ "$2" = filter-candidates ] && [ "$3" = --json-request ]; then',
      '  IFS= read -r _payload || :',
      `  if [ -f "${pinnedFile}" ]; then`,
      `    printf '%s' '${filterPinnedJson.replace(/'/g, "'\\''")}'`,
      '  else',
      `    printf '%s' '${filterNewJson.replace(/'/g, "'\\''")}'`,
      '  fi',
      '  exit 0',
      'fi',
      'if [ "$1" = repo-index ] && [ "$2" = decision ] && [ "$3" = --json-request ]; then',
      '  IFS= read -r _payload || :',
      `  touch "${pinnedFile}"`,
      `  printf '%s' '{"ok":true,"id":42,"root":"${repoAlpha}","path":"src/ledger.ts","kind":"decision","share":true,"status":"current"}'`,
      '  exit 0',
      'fi',
      'exit 1',
    ].join('\n'), { mode: 0o700 });
    chmodSync(runner, 0o700);

    const prevLab = process.env.CLAUDE_MEM_REPO_LAB;
    const prevExcluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
    process.env.CLAUDE_MEM_REPO_LAB = runner;
    process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = 'repo-secret';

    try {
      await withApp({ homeDir, dbManager }, async (base) => {
        // Foreign browser read of recent-repos must return 403
        const foreignRecent = await fetch(`${base}/api/repo-index/recent-repos`, {
          headers: { Origin: 'http://localhost:3000' },
        });
        expect(foreignRecent.status).toBe(403);

        // Same-origin recent-repos deduplicates repo-alpha across subdirs, drops non-git & excluded repo-secret
        const recentRes = await fetch(`${base}/api/repo-index/recent-repos`, {
          headers: { Origin: base },
        });
        expect(recentRes.status).toBe(200);
        const recentBody = await recentRes.json() as { repos: RecentRepoCandidate[] };
        expect(recentBody.repos).toHaveLength(1);
        expect(recentBody.repos[0].root).toBe(repoAlpha);
        expect(recentBody.repos[0].sessionCount).toBe(2);
        expect(recentBody.repos[0].enrolled).toBe(false);

        // Foreign localhost write to enroll/pin/unenroll must return 403
        for (const [ep, payload] of [
          ['/api/repo-index/enroll', { root: repoAlpha }],
          ['/api/repo-index/unenroll', { disableAll: true }],
          ['/api/repo-index/pin-observation', { observationId: 501 }],
        ] as const) {
          const r = await fetch(`${base}${ep}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:9999' },
            body: JSON.stringify(payload),
          });
          expect(r.status).toBe(403);
        }

        // Enrolling excluded repo or non-git dir must return 400
        const badNonGit = await fetch(`${base}/api/repo-index/enroll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ root: plainDir }),
        });
        expect(badNonGit.status).toBe(400);

        const badExcluded = await fetch(`${base}/api/repo-index/enroll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ root: repoSecret }),
        });
        expect(badExcluded.status).toBe(400);

        // Non-decision observation cannot be pinned
        const nonDecision = await fetch(`${base}/api/repo-index/pin-observation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ observationId: 502 }),
        });
        expect(nonDecision.status).toBe(400);

        // Pinning from an unenrolled repo asks before enrolling (never silently enrolls)
        const needsEnrollRes = await fetch(`${base}/api/repo-index/pin-observation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ observationId: 501 }),
        });
        expect(needsEnrollRes.status).toBe(200);
        const needsEnroll = await needsEnrollRes.json() as {
          ok: boolean;
          needsEnrollment?: boolean;
          repoRoot?: string;
          canSetupInApp?: boolean;
        };
        expect(needsEnroll.ok).toBe(false);
        expect(needsEnroll.needsEnrollment).toBe(true);
        expect(needsEnroll.repoRoot).toBe(repoAlpha);
        expect(needsEnroll.canSetupInApp).toBe(true);
        expect(existsSync(stateFile)).toBe(false);

        // Explicit Enable & pin enrolls repo-alpha and pins the decision in one flow
        const pinNowRes = await fetch(`${base}/api/repo-index/pin-observation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ observationId: 501, enrollIfNeeded: true, recall: true, watch: true }),
        });
        expect(pinNowRes.status).toBe(200);
        const pinNow = await pinNowRes.json() as { ok: boolean; id?: number; path?: string };
        expect(pinNow.ok).toBe(true);
        expect(pinNow.id).toBe(42);
        expect(pinNow.path).toBe('src/ledger.ts');
        expect(existsSync(stateFile)).toBe(true);

        // Pinning again reports alreadyPinned cleanly
        const pinAgainRes = await fetch(`${base}/api/repo-index/pin-observation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ observationId: 501 }),
        });
        expect(pinAgainRes.status).toBe(200);
        const pinAgain = await pinAgainRes.json() as { ok: boolean; alreadyPinned?: boolean };
        expect(pinAgain.ok).toBe(true);
        expect(pinAgain.alreadyPinned).toBe(true);

        // Unenroll disables cleanly
        const unenrollRes = await fetch(`${base}/api/repo-index/unenroll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ disableAll: true }),
        });
        expect(unenrollRes.status).toBe(200);
        const unenrollBody = await unenrollRes.json() as { ok: boolean; disabled: boolean };
        expect(unenrollBody.ok).toBe(true);
        expect(unenrollBody.disabled).toBe(true);
        expect(existsSync(stateFile)).toBe(false);
      });

      // Finding 2 & 6 regressions:
      // - Unenrolled clone B sharing project name `repo-alpha` must ask to enroll B, never pin onto enrolled clone A.
      // - Legacy `candidates` runner omitting `alreadyCurrentIds` still detects already-pinned decisions cleanly.
      const cloneB = join(tmp, 'second-copy', 'repo-alpha');
      mkdirSync(join(cloneB, '.git'), { recursive: true });
      mkdirSync(join(cloneB, 'src'), { recursive: true });
      writeFileSync(join(cloneB, 'src', 'ledger.ts'), 'export function settle() { return 2; }\n');
      sqlite.prepare(
        'INSERT INTO sdk_sessions (id, memory_session_id, project, cwd, started_at_epoch) VALUES (?, ?, ?, ?, ?)',
      ).run(5, 'sess-b1', 'repo-alpha', cloneB, 1766303000);
      sqlite.prepare(
        'INSERT INTO observations (id, memory_session_id, project, type, title, subtitle, facts, files_modified, files_read, created_at_epoch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        503,
        'sess-b1',
        'repo-alpha',
        'decision',
        'Clone B specific ledger rule',
        'Must target clone B only',
        null,
        JSON.stringify(['src/ledger.ts']),
        null,
        1766303100,
      );

      const legacyRunner = join(tmp, 'stub-legacy-cand.sh');
      const legacyStateJson = JSON.stringify({
        enabled: true,
        folders: [repoAlpha],
        recall: true,
        paused: false,
        watch: false,
        watcherRunning: false,
        capabilities: ['recall', 'trace', 'ui', 'candidates'],
        checkouts: [{
          root: repoAlpha,
          name: 'repo-alpha',
          fileCount: 1,
          files: ['src/ledger.ts'],
          decisionCount: 1,
          decisionsTruncated: false,
          decisions: [{
            id: 1,
            path: 'src/ledger.ts',
            kind: 'decision',
            approach: 'Store ledger totals in integer cents',
            reason: 'Avoids floating point rounding drift',
            evidence: 'Memory observation #501',
            share: true,
            date: '2026-12-22',
            status: 'current',
          }],
        }],
      });
      // Legacy runner omits alreadyCurrentIds
      const legacyEmptyFilterJson = JSON.stringify({ ok: true, candidates: [] });
      writeFileSync(legacyRunner, [
        '#!/bin/sh',
        'if [ "$1" = repo-index ] && [ "$2" = state ]; then',
        `  printf '%s' '${legacyStateJson.replace(/'/g, "'\\''")}'`,
        '  exit 0',
        'fi',
        'if [ "$1" = repo-index ] && [ "$2" = filter-candidates ] && [ "$3" = --json-request ]; then',
        '  IFS= read -r _payload || :',
        `  printf '%s' '${legacyEmptyFilterJson.replace(/'/g, "'\\''")}'`,
        '  exit 0',
        'fi',
        'exit 1',
      ].join('\n'), { mode: 0o700 });
      chmodSync(legacyRunner, 0o700);
      writeFileSync(wsPath, JSON.stringify({
        runner: legacyRunner,
        folders: [repoAlpha],
        recall: true,
        watch: false,
        capabilities: ['recall', 'trace', 'ui', 'candidates'],
      }), { mode: 0o600 });
      chmodSync(wsPath, 0o600);

      await withApp({ homeDir, dbManager }, async (base) => {
        // Clone B observation must NOT fall back to enrolled clone A by shared project name
        const cloneBRes = await fetch(`${base}/api/repo-index/pin-observation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ observationId: 503 }),
        });
        expect(cloneBRes.status).toBe(200);
        const cloneBBody = await cloneBRes.json() as { ok: boolean; needsEnrollment?: boolean; repoRoot?: string };
        expect(cloneBBody.ok).toBe(false);
        expect(cloneBBody.needsEnrollment).toBe(true);
        expect(cloneBBody.repoRoot).toBe(cloneB);

        // Already-saved decision on legacy runner omitting alreadyCurrentIds reports alreadyPinned
        const legacyPinnedRes = await fetch(`${base}/api/repo-index/pin-observation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ observationId: 501 }),
        });
        expect(legacyPinnedRes.status).toBe(200);
        const legacyPinned = await legacyPinnedRes.json() as { ok: boolean; alreadyPinned?: boolean };
        expect(legacyPinned.ok).toBe(true);
        expect(legacyPinned.alreadyPinned).toBe(true);
      });
    } finally {
      if (prevLab === undefined) delete process.env.CLAUDE_MEM_REPO_LAB;
      else process.env.CLAUDE_MEM_REPO_LAB = prevLab;
      if (prevExcluded === undefined) delete process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
      else process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = prevExcluded;
      sqlite.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
