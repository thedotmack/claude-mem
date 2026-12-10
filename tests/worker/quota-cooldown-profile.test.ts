import { describe, it, expect, beforeEach, afterEach, afterAll, mock, spyOn } from 'bun:test';
import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { ActiveSession } from '../../src/services/worker-types.js';
import * as providerDispatch from '../../src/services/worker/provider-dispatch.js';
import { credentialProfileKey, resolveConfigDirProfileKey, resolveSessionConfigDirProfileKey } from '../../src/shared/EnvManager.js';
import { deriveMacKeychainServiceName } from '../../src/shared/oauth-token.js';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';
import {
  tryAdmitQuotaProbe,
  recordQuotaExhausted,
  getQuotaCooldown,
  resetQuotaCooldownsForTesting,
  setClaudeProfileResolverForTesting,
  QUOTA_COOLDOWN_FILENAME,
} from '../../src/shared/quota-cooldown.js';
import {
  isObserverQuotaCooldownActive,
  OBSERVER_HEALTH_FILENAME,
  readObserverHealth,
} from '../../src/shared/observer-health.js';
import { paths, DEFAULT_CLAUDE_CONFIG_DIR } from '../../src/shared/paths.js';
import { resetDependencyStatusesForTesting } from '../../src/shared/dependency-health.js';

// Quota is per Claude account, and CLAUDE_MEM_CLAUDE_CONFIG_DIR can move the
// observer to another account between spawns. A 'claude' breaker armed while
// billing one profile must not pause capture for a different one.
describe('quota cooldown breaker — per-account claude profile', () => {
  let currentProfile = 'work';
  const ledgerPath = () => join(paths.dataDir(), QUOTA_COOLDOWN_FILENAME);

  beforeEach(() => {
    resetQuotaCooldownsForTesting();
    // The SessionRoutes cases pass the Claude setup gate first: a setup status
    // another file left behind (dependency-preflight) would turn them away.
    resetDependencyStatusesForTesting();
    currentProfile = 'work';
    setClaudeProfileResolverForTesting(() => currentProfile);
  });

  afterAll(() => {
    resetQuotaCooldownsForTesting();
  });

  it('drops a breaker armed under another profile and admits the new one', () => {
    recordQuotaExhausted('claude', 'Weekly limit reached', 'seven_day');
    currentProfile = 'personal';

    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
    expect(isObserverQuotaCooldownActive(readObserverHealth(join(paths.dataDir(), OBSERVER_HEALTH_FILENAME)))).toBe(false);
  });

  it('re-arms for the new profile if it is exhausted too', () => {
    recordQuotaExhausted('claude', 'Weekly limit reached');
    currentProfile = 'personal';
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(true);

    recordQuotaExhausted('claude', 'Weekly limit reached');
    expect(getQuotaCooldown('claude')?.profile).toBe('personal');
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);
  });

  it('does not scope non-claude providers by profile', () => {
    recordQuotaExhausted('gemini', 'Daily limit reached');
    currentProfile = 'personal';

    expect(getQuotaCooldown('gemini')?.profile).toBeUndefined();
    expect(tryAdmitQuotaProbe('gemini').admitted).toBe(false);
  });

  it('persists the profile across a restart', () => {
    recordQuotaExhausted('claude', 'Weekly limit reached', 'seven_day');
    const ledger = readFileSync(ledgerPath(), 'utf-8');
    expect(JSON.parse(ledger)[0].profile).toBe('work');

    // Simulate a fresh process reading the ledger the previous one wrote.
    resetQuotaCooldownsForTesting();
    setClaudeProfileResolverForTesting(() => currentProfile);
    writeFileSync(ledgerPath(), ledger, 'utf-8');

    expect(getQuotaCooldown('claude')?.profile).toBe('work');
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);
  });

  it('treats a persisted claude breaker without a profile as another account\'s', () => {
    mkdirSync(paths.dataDir(), { recursive: true });
    writeFileSync(ledgerPath(), JSON.stringify([
      { provider: 'claude', message: 'Weekly limit reached', window: 'seven_day', armedAtMs: Date.now() },
    ]), 'utf-8');

    expect(getQuotaCooldown('claude')?.profile).toBeUndefined();
    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('arms a late refusal under the account its generator was spawned on', () => {
    // Spawned on 'work', refused after the user switched to 'personal'.
    currentProfile = 'personal';
    recordQuotaExhausted('claude', 'Weekly limit reached', 'seven_day', undefined, 'work');

    expect(getQuotaCooldown('claude')?.profile).toBe('work');
    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
  });

  /**
   * Run one Claude generator through the real SessionRoutes: it is spawned on
   * 'work', the user switches to 'personal', then `finish` ends the run.
   */
  async function runClaudeGeneratorSpawnedOnWork(finish: (session: ActiveSession) => Promise<void>): Promise<void> {
    const { SessionRoutes } = await import('../../src/services/worker/http/routes/SessionRoutes.js');
    const session = {
      sessionDbId: 91, contentSessionId: 'content-91', memorySessionId: 'memory-91', project: 'project',
      platformSource: 'claude', userPrompt: 'prompt', abortController: new AbortController(),
      generatorPromise: null, lastPromptNumber: 1, startTime: Date.now(), cumulativeInputTokens: 0,
      cumulativeOutputTokens: 0, earliestPendingTimestamp: null, claimedMessageIds: [],
      conversationHistory: [], currentProvider: null, consecutiveRestarts: 0,
      consecutiveInvalidOutputs: 0, consecutiveContextOverflows: 0, lastGeneratorActivity: Date.now(),
    } as ActiveSession;
    const sessionManager = {
      getSession: () => session,
      getMessageBuffer: () => ({ getPendingCount: () => 1, peekTypes: () => [] }),
      // A quota/auth exit discards the buffered work (handleGeneratorExit).
      discardBufferedWork: () => 1,
      removeSessionImmediate: () => {},
    };
    const claude = {
      startSession: async () => {
        // What ClaudeProvider records at spawn, before the account switch.
        session.observerProfile = 'work';
        currentProfile = 'personal';
        await finish(session);
      },
    };
    const idle = { startSession: async () => {} };
    const routes = new SessionRoutes(sessionManager as any, {} as any, claude as any, idle as any, idle as any,
      {} as any, {} as any, { finalizeSession: async () => {} } as any);
    spyOn(providerDispatch, 'selectProviderForGenerator')
      .mockReturnValue({ provider: 'claude', gatewayProbeClaimId: null });

    try {
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
    } finally {
      mock.restore();
    }
  }

  it('carries the spawn-time account from the session to the breaker', async () => {
    await runClaudeGeneratorSpawnedOnWork(async session => {
      session.abortReason = 'quota:seven_day';
    });

    expect(getQuotaCooldown('claude')?.profile).toBe('work');
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(true);
  });

  it.each([
    ['quota_exhausted', undefined],
    ['rate_limit', undefined],
    ['auth_invalid', 'auth'],
  ] as const)('arms a thrown %s refusal under the spawn-time account too', async (kind, cause) => {
    await runClaudeGeneratorSpawnedOnWork(async () => {
      throw new ClassifiedProviderError('Refused by the provider', { kind, cause: null });
    });

    expect(getQuotaCooldown('claude')?.profile).toBe('work');
    expect(getQuotaCooldown('claude')?.cause).toBe(cause);
  });
});

// Two config dirs with the same basename are two accounts; the key must not
// merge them, and must not write the path (and the username) anywhere.
describe('credentialProfileKey', () => {
  const explicit = (configDir: string) => ({ configDir, explicitConfigDir: true });

  it('keeps config dirs that share a basename apart', () => {
    const first = credentialProfileKey(explicit('/home/alice/accounts/work'));
    const second = credentialProfileKey(explicit('/home/alice/clients/work'));
    expect(first).not.toBe(second);
    expect(first.startsWith('work#')).toBe(true);
    expect(first).not.toContain('alice');
  });

  it('keys the same credential the keychain read uses', () => {
    const profile = explicit('/home/alice/accounts/work');
    const keychainSuffix = deriveMacKeychainServiceName(profile).split('-').pop();
    expect(credentialProfileKey(profile)).toBe(`work#${keychainSuffix}`);
  });
});

// The account quota state is keyed by also carries the credential the next
// spawn bills (#7059): ~/.claude-mem/.env is re-read on every spawn, so
// switching subscription↔ANTHROPIC_API_KEY — or rotating the key — is an
// account switch, and a breaker armed by the previous credential must drop at
// the next admission instead of pausing capture for a whole window. These
// tests drive the REAL profile resolution (env file + config dir), not the
// testing resolver override.
describe('quota cooldown breaker — the .env credential within a profile', () => {
  let tempDir: string;
  let savedEnv: Record<string, string | undefined>;
  const MANAGED_KEYS = ['CLAUDE_MEM_ENV_FILE', 'CLAUDE_MEM_CLAUDE_CONFIG_DIR'] as const;
  const dirKey = () => credentialProfileKey({ configDir: tempDir, explicitConfigDir: true });
  const setEnvFile = (content: string) => writeFileSync(join(tempDir, '.env'), content, { mode: 0o600 });
  const fingerprintOf = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 8);

  beforeEach(() => {
    resetQuotaCooldownsForTesting();
    resetDependencyStatusesForTesting();
    savedEnv = {};
    for (const key of MANAGED_KEYS) {
      savedEnv[key] = process.env[key];
    }
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-credential-identity-'));
    process.env.CLAUDE_MEM_ENV_FILE = join(tempDir, '.env');
    process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR = tempDir;
  });

  afterEach(() => {
    for (const key of MANAGED_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(tempDir, { recursive: true, force: true });
    resetQuotaCooldownsForTesting();
  });

  afterAll(() => resetQuotaCooldownsForTesting());

  it('arms under a profile that names the API key billing it, and no secret', () => {
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\n');
    recordQuotaExhausted('claude', 'Credit balance is too low');

    expect(getQuotaCooldown('claude')?.profile).toBe(`${dirKey()}@api-key#${fingerprintOf('sk-ant-key-one')}`);
    expect(getQuotaCooldown('claude')?.profile).not.toContain('sk-ant-key-one');
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);
  });

  it('drops a spent key\'s breaker when the key is rotated', () => {
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\n');
    recordQuotaExhausted('claude', 'Credit balance is too low');
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-two\n');

    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it("drops a spent key's breaker when the primary moves back to the login", () => {
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\n');
    recordQuotaExhausted('claude', 'Credit balance is too low');
    rmSync(join(tempDir, '.env'));

    expect(tryAdmitQuotaProbe('claude').admitted).toBe(true);
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it("drops the login's breaker when an API key takes over as the primary", () => {
    recordQuotaExhausted('claude', 'Memory capture paused by the Claude usage reserve guard.');
    expect(getQuotaCooldown('claude')?.profile).toBe(`${dirKey()}@subscription`);

    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\n');
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(true);
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('keeps holding while the .env credential is unchanged', () => {
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\n');
    recordQuotaExhausted('claude', 'Credit balance is too low');

    expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);
    expect(getQuotaCooldown('claude')).not.toBeNull();
  });

  it('keeps holding when an unrelated .env key changes', () => {
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\n');
    recordQuotaExhausted('claude', 'Credit balance is too low');
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\nGEMINI_API_KEY=gemini-key\n');

    expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);
    expect(getQuotaCooldown('claude')).not.toBeNull();
  });

  it('drops an auth-token breaker when the token is rotated', () => {
    setEnvFile('ANTHROPIC_AUTH_TOKEN=tok-one\n');
    recordQuotaExhausted('claude', 'Refused');
    expect(getQuotaCooldown('claude')?.profile).toBe(`${dirKey()}@auth-token#${fingerprintOf('tok-one')}`);

    setEnvFile('ANTHROPIC_AUTH_TOKEN=tok-two\n');
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(true);
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('reads the credential the spawn env is built from: the key wins over a gateway URL', () => {
    setEnvFile('ANTHROPIC_BASE_URL=https://gateway.example\nANTHROPIC_API_KEY=sk-ant-key-one\n');
    recordQuotaExhausted('claude', 'Credit balance is too low');

    expect(getQuotaCooldown('claude')?.profile).toBe(`${dirKey()}@api-key#${fingerprintOf('sk-ant-key-one')}`);
  });

  it('drops the login\'s breaker when a gateway takes over', () => {
    recordQuotaExhausted('claude', 'Memory capture paused by the Claude usage reserve guard.');
    setEnvFile('ANTHROPIC_BASE_URL=https://gateway.example\n');

    // Armed by the login, which no longer bills: the next admission drops it.
    expect(getQuotaCooldown('claude')?.profile).toBe(`${dirKey()}@subscription`);
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(true);
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('drops a persisted breaker armed before the credential joined the key (one re-probe on upgrade)', () => {
    mkdirSync(paths.dataDir(), { recursive: true });
    writeFileSync(join(paths.dataDir(), QUOTA_COOLDOWN_FILENAME), JSON.stringify([
      { provider: 'claude', profile: dirKey(), message: 'Credit balance is too low', armedAtMs: Date.now() },
    ]), 'utf-8');
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\n');

    expect(getQuotaCooldown('claude')?.profile).toBe(dirKey());
    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('keys a session-scoped observer account by the same worker-wide credential', () => {
    setEnvFile('ANTHROPIC_API_KEY=sk-ant-key-one\n');

    expect(resolveSessionConfigDirProfileKey(tempDir)).toBe(resolveConfigDirProfileKey());
    expect(resolveSessionConfigDirProfileKey(tempDir)).toBe(`${dirKey()}@api-key#${fingerprintOf('sk-ant-key-one')}`);
  });
});
