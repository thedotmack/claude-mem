import { describe, it, expect, beforeEach, afterEach, afterAll } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  cooldownAppliesToCurrentAccount,
  getQuotaCooldown,
  recordQuotaExhausted,
  resetQuotaCooldownsForTesting,
  tryAdmitQuotaProbe,
} from '../../src/shared/quota-cooldown.js';
import {
  OBSERVER_HEALTH_FILENAME,
  readObserverHealth,
} from '../../src/shared/observer-health.js';
import { paths } from '../../src/shared/paths.js';

// Quota is per Claude credential, not just per config dir. ~/.claude-mem/.env
// can swap a subscription login for an ANTHROPIC_API_KEY (or rotate the key)
// between spawns; a breaker armed by the previous credential must not pause
// capture on the new one until the old window expires.
describe('quota cooldown breaker — per-credential claude env', () => {
  let tempDir: string;
  let envFile: string;
  let savedEnvFile: string | undefined;

  function writeEnv(contents: string): void {
    writeFileSync(envFile, contents, 'utf-8');
  }

  function writeApiKey(key: string): void {
    writeEnv(`ANTHROPIC_API_KEY=${key}\n`);
  }

  beforeEach(() => {
    savedEnvFile = process.env.CLAUDE_MEM_ENV_FILE;
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-quota-credential-'));
    envFile = join(tempDir, '.env');
    writeEnv('');
    process.env.CLAUDE_MEM_ENV_FILE = envFile;
    resetQuotaCooldownsForTesting();
  });

  afterEach(() => {
    resetQuotaCooldownsForTesting();
    if (savedEnvFile === undefined) delete process.env.CLAUDE_MEM_ENV_FILE;
    else process.env.CLAUDE_MEM_ENV_FILE = savedEnvFile;
    rmSync(tempDir, { recursive: true, force: true });
  });

  afterAll(() => {
    resetQuotaCooldownsForTesting();
  });

  it('drops a subscription breaker when an API key is added to .env', () => {
    recordQuotaExhausted('claude', 'Five hour limit reached', 'five_hour', undefined, undefined, 'subscription');
    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: false, claimId: null });

    writeApiKey('sk-ant-new-key');

    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('drops an API-key breaker when the key is removed to bill the subscription', () => {
    writeApiKey('sk-ant-spent-key');
    recordQuotaExhausted('claude', 'Credit balance is too low', undefined, undefined, undefined, 'api-key');
    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: false, claimId: null });

    writeEnv('');

    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('drops an API-key breaker when the key is rotated', () => {
    writeApiKey('sk-ant-exhausted');
    recordQuotaExhausted('claude', 'Credit balance is too low', undefined, undefined, undefined, 'api-key');

    writeApiKey('sk-ant-funded');

    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('keeps the breaker while the same credential is still selected', () => {
    const key = 'sk-ant-still-exhausted';
    writeApiKey(key);
    recordQuotaExhausted('claude', 'Credit balance is too low', undefined, undefined, undefined, 'api-key');

    writeApiKey(key);

    expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);
    expect(getQuotaCooldown('claude')?.auth).toBe('api-key');
  });

  it('drops an untagged breaker when either configured credential changes', () => {
    writeEnv('ANTHROPIC_API_KEY=sk-ant-primary\nANTHROPIC_FALLBACK_API_KEY=sk-ant-fallback-a\n');
    // Untagged: armed when the primary and its stand-in were both refused.
    recordQuotaExhausted('claude', 'Weekly limit reached', 'seven_day');

    writeEnv('ANTHROPIC_API_KEY=sk-ant-primary\nANTHROPIC_FALLBACK_API_KEY=sk-ant-fallback-b\n');

    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('mirrors the armed credential so SessionStart stops showing a switched-away pause', () => {
    recordQuotaExhausted('claude', 'Five hour limit reached', 'five_hour', undefined, undefined, 'subscription');
    const mirrored = readObserverHealth(join(paths.dataDir(), OBSERVER_HEALTH_FILENAME))?.quotaCooldown;
    expect(mirrored).not.toBeNull();

    writeApiKey('sk-ant-new-key');

    expect(cooldownAppliesToCurrentAccount(mirrored!)).toBe(false);
  });
});
