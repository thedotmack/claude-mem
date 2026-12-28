import { describe, it, expect, beforeEach, afterEach, afterAll } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  cooldownAppliesToCurrentAccount,
  getQuotaCooldown,
  QUOTA_COOLDOWN_FILENAME,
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

  // ANTHROPIC_BASE_URL decides first at spawn (buildIsolatedEnvWithFreshOAuth),
  // so the same key on another gateway, or on direct Anthropic, is another account.
  it('drops a gateway breaker when the gateway changes but the key stays the same', () => {
    writeEnv('ANTHROPIC_BASE_URL=https://gw-a.example\nANTHROPIC_API_KEY=k1\n');
    recordQuotaExhausted('claude', 'Credit balance is too low', undefined, undefined, undefined, 'api-key');
    expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);

    writeEnv('ANTHROPIC_BASE_URL=https://gw-b.example\nANTHROPIC_API_KEY=k1\n');

    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('drops a gateway breaker when the base URL is removed and the same key goes direct', () => {
    writeEnv('ANTHROPIC_BASE_URL=https://gw-a.example\nANTHROPIC_API_KEY=k1\n');
    recordQuotaExhausted('claude', 'Credit balance is too low', undefined, undefined, undefined, 'api-key');

    writeApiKey('k1');

    expect(tryAdmitQuotaProbe('claude')).toEqual({ admitted: true, claimId: null });
    expect(getQuotaCooldown('claude')).toBeNull();
  });

  it('keeps a legacy breaker without a credential identity on the profile-only rule', () => {
    writeApiKey('sk-ant-old');
    recordQuotaExhausted('claude', 'Credit balance is too low', undefined, undefined, undefined, 'api-key');
    const ledgerPath = join(paths.dataDir(), QUOTA_COOLDOWN_FILENAME);
    const legacyRows = JSON.parse(readFileSync(ledgerPath, 'utf-8')).map(
      ({ credentialKey: _credentialKey, ...row }: Record<string, unknown>) => row,
    );
    expect(legacyRows[0].credentialKey).toBeUndefined();

    // A fresh process hydrates the ledger an older build wrote.
    resetQuotaCooldownsForTesting();
    mkdirSync(paths.dataDir(), { recursive: true });
    writeFileSync(ledgerPath, JSON.stringify(legacyRows), 'utf-8');
    writeApiKey('sk-ant-new');

    expect(tryAdmitQuotaProbe('claude').admitted).toBe(false);
    expect(getQuotaCooldown('claude')?.credentialKey).toBeUndefined();
  });

  it('mirrors the armed credential so SessionStart stops showing a switched-away pause', () => {
    recordQuotaExhausted('claude', 'Five hour limit reached', 'five_hour', undefined, undefined, 'subscription');
    const mirrored = readObserverHealth(join(paths.dataDir(), OBSERVER_HEALTH_FILENAME))?.quotaCooldown;
    expect(mirrored).not.toBeNull();

    writeApiKey('sk-ant-new-key');

    expect(cooldownAppliesToCurrentAccount(mirrored!)).toBe(false);
  });
});
