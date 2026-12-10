import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'fs';
import { pathToFileURL } from 'url';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildIsolatedEnv } from '../../src/shared/EnvManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ingestObservation, setIngestContext } from '../../src/services/worker/http/shared.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import {
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
  setClaudeProfileResolverForTesting,
  tryAdmitQuotaProbe,
} from '../../src/shared/quota-cooldown.js';

let tempRoot: string | undefined;
let store: SessionStore | undefined;
let settingsSpy: ReturnType<typeof spyOn<typeof SettingsDefaultsManager, 'loadFromFile'>> | undefined;

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'claude-mem-observer-account-'));
  mkdirSync(join(tempRoot, 'data'), { recursive: true });
  settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue({
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_CLAUDE_CONFIG_DIR: '',
    CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR: '',
    CLAUDE_MEM_OBSERVER_ACCOUNT: 'session',
  });
});

afterEach(() => {
  settingsSpy?.mockRestore();
  settingsSpy = undefined;
  try { store?.close(); } catch {}
  store = undefined;
  resetQuotaCooldownsForTesting();
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  tempRoot = undefined;
});

describe('per-session observer account (#6996)', () => {
  it('spawns the observer with the session account instead of the worker profile', () => {
    const seatB = mkdtempSync(join(tempRoot!, 'seat-b-'));
    const previousConfigDir = process.env.CLAUDE_CONFIG_DIR;
    delete process.env.CLAUDE_CONFIG_DIR;
    try {
      const env = buildIsolatedEnv(true, { sessionConfigDir: seatB });
      expect(env.CLAUDE_CONFIG_DIR).toBe(seatB);
    } finally {
      if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previousConfigDir;
    }
  });

  it('treats a null session account as the default even when the worker has a profile', () => {
    settingsSpy!.mockReturnValue({
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_CLAUDE_CONFIG_DIR: join(tempRoot!, 'worker-profile'),
      CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR: '',
      CLAUDE_MEM_OBSERVER_ACCOUNT: 'session',
    });
    const env = buildIsolatedEnv(true, { sessionConfigDir: null });
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('records the session account on the live session during observation ingest', async () => {
    const seatB = join(tempRoot!, 'seat-b');
    store = new SessionStore(join(tempRoot!, 'data', 'claude-mem.db'));
    const seen: Array<string | null> = [];
    const sessionManager = {
      setObserverClaudeConfigDir: (_sessionDbId: number, configDir: string | null) => { seen.push(configDir); },
      queueObservation: () => 1,
    };
    setIngestContext({
      sessionManager: sessionManager as never,
      dbManager: { getSessionStore: () => store } as never,
      eventBroadcaster: { broadcastObservationQueued: () => {} } as never,
    });

    const result = await ingestObservation({
      contentSessionId: 'content-session-account',
      toolName: 'Read',
      toolInput: { file_path: join(tempRoot!, 'a.ts') },
      toolResponse: { success: true },
      cwd: tempRoot!,
      observerClaudeConfigDir: seatB,
    });

    expect(result.ok).toBe(true);
    expect(seen).toEqual([seatB]);
  });

  it('sends the session account through the live hook handoff', async () => {
    const seatB = join(tempRoot!, 'seat-b');
    const hookDataDir = join(tempRoot!, 'hook-data');
    mkdirSync(hookDataDir, { recursive: true });
    const repoRoot = join(import.meta.dir, '..', '..');
    const moduleUrl = (relativePath: string) => pathToFileURL(join(repoRoot, relativePath)).href;
    const source = `
      const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        async fetch(request) {
          const body = await request.text();
          console.log('BODY:' + body);
          return new Response('{}', { headers: { 'content-type': 'application/json' } });
        },
      });
      process.env.CLAUDE_MEM_WORKER_PORT = String(server.port);
      process.env.CLAUDE_MEM_WORKER_HOST = '127.0.0.1';
      process.env.CLAUDE_MEM_DATA_DIR = ${JSON.stringify(hookDataDir)};
      process.env.CLAUDE_MEM_OBSERVER_ACCOUNT = 'session';
      process.env.CLAUDE_CONFIG_DIR = ${JSON.stringify(seatB)};
      process.env.CLAUDE_MEM_TELEMETRY = '0';
      const { observationHandler } = await import(${JSON.stringify(moduleUrl('src/cli/handlers/observation.ts'))});
      const { settleHookSpoolNudges } = await import(${JSON.stringify(moduleUrl('src/cli/spool-hook-event.ts'))});
      await observationHandler.execute({
        sessionId: 'content-session-hook-account',
        cwd: ${JSON.stringify(tempRoot!)},
        platform: 'claude-code',
        toolName: 'Read',
        toolInput: { file_path: ${JSON.stringify(join(tempRoot!, 'a.ts'))} },
        toolResponse: { success: true },
        toolUseId: 'toolu_account_1',
      });
      await settleHookSpoolNudges();
      server.stop(true);
    `;
    const child = Bun.spawn([process.execPath, '-e', source], {
      cwd: repoRoot,
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: hookDataDir, CLAUDE_MEM_TELEMETRY: '0' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode).toBe(0);
    const bodyLine = stdout.split('\n').find(line => line.startsWith('BODY:'));
    expect(bodyLine).toBeDefined();
    expect(JSON.parse(bodyLine!.slice('BODY:'.length))).toMatchObject({
      contentSessionId: 'content-session-hook-account',
      observerClaudeConfigDir: seatB,
    });
    void stderr;
  });

  it('keeps one seat\'s quota breaker from pausing another seat', () => {
    const seatA = 'seat-a#11111111';
    const seatB = 'seat-b#22222222';
    setClaudeProfileResolverForTesting(() => seatA);
    recordQuotaExhausted('claude', 'five hour allowance spent', 'five_hour', undefined, seatA);

    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: seatA }).admitted).toBe(false);
    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: seatB }).admitted).toBe(true);
  });
});
