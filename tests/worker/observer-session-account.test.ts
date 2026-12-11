import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildIsolatedEnv } from '../../src/shared/EnvManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ingestObservation, setIngestContext } from '../../src/services/worker/http/shared.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import {
  clearQuotaCooldown,
  cooldownAppliesToCurrentAccount,
  getQuotaCooldown,
  QUOTA_COOLDOWN_FILENAME,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
  setClaudeProfileResolverForTesting,
  tryAdmitQuotaProbe,
} from '../../src/shared/quota-cooldown.js';
import { normalizeSessionObserverConfigDir, sessionObserverProfileKey } from '../../src/shared/observer-account.js';
import { paths } from '../../src/shared/paths.js';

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

  it('keeps each seat\'s pause when another seat is paused or recovers', () => {
    const seatA = 'seat-a#11111111';
    const seatB = 'seat-b#22222222';
    setClaudeProfileResolverForTesting(() => 'worker#00000000');
    recordQuotaExhausted('claude', 'five hour allowance spent', 'five_hour', undefined, seatA, undefined, undefined, { claudeProfile: seatA });
    recordQuotaExhausted('claude', 'five hour allowance spent', 'five_hour', undefined, seatB, undefined, undefined, { claudeProfile: seatB });

    // B's hold sits beside A's instead of overwriting it.
    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: seatA }).admitted).toBe(false);
    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: seatB }).admitted).toBe(false);
    // A seat that never hit its limit, and the worker-wide account, still run.
    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: 'seat-c#33333333' }).admitted).toBe(true);
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(true);

    // A good request on A clears only A.
    clearQuotaCooldown('claude', { claudeProfile: seatA });
    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: seatA }).admitted).toBe(true);
    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: seatB }).admitted).toBe(false);
  });

  it('restores per-seat pauses after a restart', () => {
    const seatA = 'seat-a#11111111';
    const seatB = 'seat-b#22222222';
    recordQuotaExhausted('claude', 'weekly allowance spent', 'seven_day', undefined, seatA, undefined, undefined, { claudeProfile: seatA });
    recordQuotaExhausted('claude', 'weekly allowance spent', 'seven_day', undefined, seatB, undefined, undefined, { claudeProfile: seatB });
    const ledgerPath = join(paths.dataDir(), QUOTA_COOLDOWN_FILENAME);
    const ledger = readFileSync(ledgerPath, 'utf-8');
    expect(JSON.parse(ledger)).toHaveLength(2);

    resetQuotaCooldownsForTesting();
    mkdirSync(paths.dataDir(), { recursive: true });
    writeFileSync(ledgerPath, ledger, 'utf-8');

    expect(getQuotaCooldown('claude', { claudeProfile: seatA })?.profile).toBe(seatA);
    expect(getQuotaCooldown('claude', { claudeProfile: seatB })?.profile).toBe(seatB);
    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: seatA }).admitted).toBe(false);
    expect(tryAdmitQuotaProbe('claude', Date.now(), { claudeProfile: seatB }).admitted).toBe(false);
  });

  it('shows a paused seat in account-free readers such as the session-start notice', () => {
    setClaudeProfileResolverForTesting(() => 'worker#00000000');
    const held = { provider: 'claude', profile: 'seat-b#22222222', accountScoped: true };
    expect(cooldownAppliesToCurrentAccount(held)).toBe(true);
    expect(cooldownAppliesToCurrentAccount(held, { claudeProfile: 'seat-a#11111111' })).toBe(false);
    expect(cooldownAppliesToCurrentAccount({ provider: 'claude', profile: 'seat-b#22222222' })).toBe(false);
  });

  it('names no per-session account while the opt-in is off', () => {
    const session = { observerClaudeConfigDir: join(tempRoot!, 'seat-b') };
    expect(sessionObserverProfileKey(session, { CLAUDE_MEM_OBSERVER_ACCOUNT: '' })).toBeUndefined();
    expect(sessionObserverProfileKey(session, { CLAUDE_MEM_OBSERVER_ACCOUNT: 'session' })).toBeDefined();
  });

  it('accepts only an absolute path as a session account', () => {
    const seatB = join(tempRoot!, 'seat-b');
    expect(normalizeSessionObserverConfigDir(seatB)).toBe(seatB);
    expect(normalizeSessionObserverConfigDir('relative/seat')).toBeUndefined();
    expect(normalizeSessionObserverConfigDir('  ')).toBeNull();
    expect(normalizeSessionObserverConfigDir(null)).toBeNull();
    expect(normalizeSessionObserverConfigDir(undefined)).toBeUndefined();
  });
});
