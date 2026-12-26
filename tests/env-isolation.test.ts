import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, spyOn } from 'bun:test';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  envFilePath,
  buildIsolatedEnv,
  buildOpenCodeEnv,
  buildIsolatedEnvWithFreshOAuth,
  loadClaudeMemEnv,
  saveClaudeMemEnv,
  getAuthMethodDescription,
  hasConfiguredClaudeOAuthToken,
  resolveConfigDirProfileKey,
} from '../src/shared/EnvManager.js';
import { sanitizeEnv } from '../src/supervisor/env-sanitizer.js';
import * as oauthToken from '../src/shared/oauth-token.js';
import { SettingsDefaultsManager } from '../src/shared/SettingsDefaultsManager.js';
import { paths, CLAUDE_CONFIG_DIR, DEFAULT_CLAUDE_CONFIG_DIR, MARKETPLACE_ROOT } from '../src/shared/paths.js';
import { logger } from '../src/utils/logger.js';
// CJS interop: the check is a .cjs module exporting findViolations.
import { createRequire } from 'module';
const requireCjs = createRequire(import.meta.url);
type SpawnEnvViolation = { file: string; line: number; variable: string | null; exemptKey: string };
const { findViolations, findViolationsInSources, unexemptedViolations } = requireCjs('../scripts/check-spawn-env-discipline.cjs') as {
  findViolations: () => SpawnEnvViolation[];
  findViolationsInSources: (sources: Array<{ file: string; source: string }>) => SpawnEnvViolation[];
  unexemptedViolations: (violations: SpawnEnvViolation[]) => SpawnEnvViolation[];
};

/**
 * Tests for issue #2375: ANTHROPIC_BASE_URL must not leak from the parent
 * shell into the spawned worker's isolatedEnv, AND the OAuth-skip predicate
 * must not inject the user's Anthropic OAuth token onto a custom gateway URL
 * (which would be a token leak to a third party).
 *
 * Redirect EnvManager to a per-suite temp file via CLAUDE_MEM_ENV_FILE so
 * the user's real ~/.claude-mem/.env is never read or mutated even if a test
 * fails mid-flight. envFilePath() resolves the override on every call, so
 * this works regardless of the order other tests imported the module.
 */

const TEST_DATA_DIR = fs.mkdtempSync(join(tmpdir(), 'claude-mem-env-isolation-'));
const TEST_ENV_FILE = join(TEST_DATA_DIR, '.env');
const ORIGINAL_ENV_FILE = process.env.CLAUDE_MEM_ENV_FILE;

const ORIGINAL_BASE_URL = process.env.ANTHROPIC_BASE_URL;
const ORIGINAL_API_KEY = process.env.ANTHROPIC_API_KEY;
const ORIGINAL_AUTH_TOKEN = process.env.ANTHROPIC_AUTH_TOKEN;
const ORIGINAL_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN;

function clearEnvFile(): void {
  if (fs.existsSync(TEST_ENV_FILE)) {
    fs.unlinkSync(TEST_ENV_FILE);
  }
}

function clearAnthropicEnv(): void {
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
}

function restoreOriginalEnv(): void {
  if (ORIGINAL_BASE_URL === undefined) {
    delete process.env.ANTHROPIC_BASE_URL;
  } else {
    process.env.ANTHROPIC_BASE_URL = ORIGINAL_BASE_URL;
  }
  if (ORIGINAL_API_KEY === undefined) {
    delete process.env.ANTHROPIC_API_KEY;
  } else {
    process.env.ANTHROPIC_API_KEY = ORIGINAL_API_KEY;
  }
  if (ORIGINAL_AUTH_TOKEN === undefined) {
    delete process.env.ANTHROPIC_AUTH_TOKEN;
  } else {
    process.env.ANTHROPIC_AUTH_TOKEN = ORIGINAL_AUTH_TOKEN;
  }
  if (ORIGINAL_OAUTH_TOKEN === undefined) {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  } else {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = ORIGINAL_OAUTH_TOKEN;
  }
}

describe('Issue #2375: ANTHROPIC_BASE_URL env-var isolation', () => {
  beforeAll(() => {
    fs.mkdirSync(TEST_DATA_DIR, { recursive: true, mode: 0o700 });
    process.env.CLAUDE_MEM_ENV_FILE = TEST_ENV_FILE;
    expect(envFilePath()).toBe(TEST_ENV_FILE);
  });

  afterAll(() => {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
    if (ORIGINAL_ENV_FILE === undefined) {
      delete process.env.CLAUDE_MEM_ENV_FILE;
    } else {
      process.env.CLAUDE_MEM_ENV_FILE = ORIGINAL_ENV_FILE;
    }
  });

  beforeEach(() => {
    clearEnvFile();
    clearAnthropicEnv();
  });

  afterEach(() => {
    clearEnvFile();
    restoreOriginalEnv();
  });

  it('leaked ANTHROPIC_BASE_URL is stripped from isolatedEnv', () => {
    // No .env file exists. The parent shell sets a stray ANTHROPIC_BASE_URL —
    // this MUST NOT propagate into the subprocess isolatedEnv, because doing
    // so used to trigger the OAuth-skip path and leave the worker with no
    // credentials at all.
    process.env.ANTHROPIC_BASE_URL = 'https://shouldnotleak.example';

    const result = buildIsolatedEnv();

    expect(result.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('keeps a shell gateway with its OpenCode key and out of the Claude Code environment', () => {
    process.env.ANTHROPIC_API_KEY = 'shell-key';
    process.env.ANTHROPIC_BASE_URL = 'https://shell.example';
    const openCode = buildOpenCodeEnv();
    expect(openCode.ANTHROPIC_API_KEY).toBe('shell-key');
    expect(openCode.ANTHROPIC_BASE_URL).toBe('https://shell.example');
    const claude = buildIsolatedEnv();
    expect(claude.ANTHROPIC_API_KEY).toBeUndefined();
    expect(claude.ANTHROPIC_BASE_URL).toBeUndefined();

    fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=file-key\n');
    const configured = buildOpenCodeEnv();
    expect(configured.ANTHROPIC_API_KEY).toBe('file-key');
    expect(configured.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('saveClaudeMemEnv narrows an existing permissive .env to owner-only atomically', () => {
    // A pre-existing world-readable .env must not stay readable while new keys
    // land: the write goes through the atomic writer with the mode from the
    // first byte, and the previous contents survive-or-replace whole.
    fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-old\n', { mode: 0o644 });
    try { fs.chmodSync(TEST_ENV_FILE, 0o644); } catch { /* Windows: mode is a no-op */ }
    const inodeBefore = fs.statSync(TEST_ENV_FILE).ino;

    saveClaudeMemEnv({ GEMINI_API_KEY: 'gemini-key' });

    if (process.platform !== 'win32') {
      expect(fs.statSync(TEST_ENV_FILE).mode & 0o777).toBe(0o600);
      // A new inode means the file was replaced by rename, not truncated in place
      // (a truncate-write keeps the inode and the old permissive window).
      expect(fs.statSync(TEST_ENV_FILE).ino).not.toBe(inodeBefore);
    }
    expect(loadClaudeMemEnv()).toMatchObject({ ANTHROPIC_API_KEY: 'sk-ant-old', GEMINI_API_KEY: 'gemini-key' });
    // No temp residue from the atomic write.
    expect(fs.readdirSync(TEST_DATA_DIR).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('~/.claude-mem/.env BASE_URL + AUTH_TOKEN reaches isolatedEnv', () => {
    // User intentionally configured a gateway with a gateway-appropriate
    // auth token. Both must be re-injected into isolatedEnv.
    fs.writeFileSync(
      TEST_ENV_FILE,
      'ANTHROPIC_BASE_URL=https://gateway.example\nANTHROPIC_AUTH_TOKEN=test-token\n',
      { mode: 0o600 },
    );

    const result = buildIsolatedEnv();

    expect(result.ANTHROPIC_BASE_URL).toBe('https://gateway.example');
    expect(result.ANTHROPIC_AUTH_TOKEN).toBe('test-token');
  });

  it('reads the first key of a BOM-prefixed .env (Notepad / PowerShell "UTF-8")', () => {
    fs.writeFileSync(
      TEST_ENV_FILE,
      '\uFEFFANTHROPIC_BASE_URL=https://gateway.example\nANTHROPIC_AUTH_TOKEN=test-token\n',
      { mode: 0o600 },
    );

    const result = buildIsolatedEnv();

    expect(result.ANTHROPIC_BASE_URL).toBe('https://gateway.example');
    expect(result.ANTHROPIC_AUTH_TOKEN).toBe('test-token');
  });

  it('bare .env BASE_URL alone does not trigger OAuth fetch', async () => {
    // A user with a tokenless gateway (e.g. mTLS at the network boundary)
    // configures BASE_URL only. The three-branch predicate must hit the
    // BASE_URL-set branch BEFORE OAuth lookup, so CLAUDE_CODE_OAUTH_TOKEN
    // must NOT appear in the result. This is the security-regression guard
    // against a token leak to a third-party gateway.
    //
    // Note: EnvManager captures readClaudeOAuthToken via a named import at
    // module load, so spyOn on the namespace export only weakly observes
    // the call (the binding inside EnvManager is independent). The
    // behavioral assertions (BASE_URL re-injected AND OAuth token NOT
    // injected) are the load-bearing checks: in the no-OAuth-injection
    // outcome, the only execution path that produces this combination is
    // the new BASE_URL-first branch returning early.
    fs.writeFileSync(
      TEST_ENV_FILE,
      'ANTHROPIC_BASE_URL=https://gateway.example\n',
      { mode: 0o600 },
    );

    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken');

    try {
      const result = await buildIsolatedEnvWithFreshOAuth();

      expect(result.ANTHROPIC_BASE_URL).toBe('https://gateway.example');
      expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      // Best-effort sanity check; see note above.
      expect(oauthSpy).not.toHaveBeenCalled();
    } finally {
      oauthSpy.mockRestore();
    }
  });

  describe('standIn (the quota-fallback credential)', () => {
    const presentToken: oauthToken.OAuthTokenResult = { kind: 'present', token: 'oauth-token', source: 'keychain' };

    it("'subscription' drops the .env key and injects the login token", async () => {
      fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-spent\n', { mode: 0o600 });
      const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(presentToken);
      try {
        const result = await buildIsolatedEnvWithFreshOAuth(true, { standIn: 'subscription' });
        expect(result.ANTHROPIC_API_KEY).toBeUndefined();
        expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBe('oauth-token');
      } finally {
        oauthSpy.mockRestore();
      }
    });

    it("'subscription' keeps the .env key when no login token is available", async () => {
      fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-spent\n', { mode: 0o600 });
      const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken')
        .mockResolvedValue({ kind: 'absent', reason: 'no login' });
      try {
        const result = await buildIsolatedEnvWithFreshOAuth(true, { standIn: 'subscription' });
        expect(result.ANTHROPIC_API_KEY).toBe('sk-ant-spent');
        expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      } finally {
        oauthSpy.mockRestore();
      }
    });

    it("'subscription' leaves an expired stored login for the CLI to refresh", async () => {
      const profile = fs.mkdtempSync(join(TEST_DATA_DIR, 'expired-login-'));
      const previousProfile = process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR = profile;
      fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-spent\nANTHROPIC_AUTH_TOKEN=spent-token\n');
      fs.writeFileSync(join(profile, '.credentials.json'), JSON.stringify({
        claudeAiOauth: { accessToken: 'expired-access', refreshToken: 'refresh-token', expiresAt: Date.now() - 3_600_000 },
      }));
      const expired = oauthToken.readClaudeCredentialsFile(profile);
      const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(expired);
      try {
        expect(expired.kind).toBe('expired');
        const result = await buildIsolatedEnvWithFreshOAuth(true, { standIn: 'subscription' });
        expect(result.CLAUDE_CONFIG_DIR).toBe(profile);
        expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
        expect(result.ANTHROPIC_API_KEY).toBeUndefined();
        expect(result.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      } finally {
        oauthSpy.mockRestore();
        if (previousProfile === undefined) delete process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR = previousProfile;
        fs.rmSync(profile, { recursive: true, force: true });
      }
    });

    it('is ignored under a gateway ANTHROPIC_BASE_URL', async () => {
      fs.writeFileSync(
        TEST_ENV_FILE,
        'ANTHROPIC_BASE_URL=https://gateway.example\nANTHROPIC_API_KEY=sk-gateway\n',
        { mode: 0o600 },
      );
      const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(presentToken);
      try {
        const result = await buildIsolatedEnvWithFreshOAuth(true, { standIn: 'subscription' });
        expect(result.ANTHROPIC_API_KEY).toBe('sk-gateway');
        expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      } finally {
        oauthSpy.mockRestore();
      }
    });

    it('leaves the key alone, and never passes the fallback key, without standIn', async () => {
      fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-live\nANTHROPIC_FALLBACK_API_KEY=sk-ant-fallback\n', { mode: 0o600 });
      const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(presentToken);
      try {
        const result = await buildIsolatedEnvWithFreshOAuth();
        expect(result.ANTHROPIC_API_KEY).toBe('sk-ant-live');
        expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
        expect(result.ANTHROPIC_FALLBACK_API_KEY).toBeUndefined();
      } finally {
        oauthSpy.mockRestore();
      }
    });

    it('never passes a shell-exported fallback key to the CLI without standIn', async () => {
      const previous = process.env.ANTHROPIC_FALLBACK_API_KEY;
      process.env.ANTHROPIC_FALLBACK_API_KEY = 'sk-ant-shell-fallback';
      const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(presentToken);
      try {
        const result = await buildIsolatedEnvWithFreshOAuth();
        expect(result.ANTHROPIC_FALLBACK_API_KEY).toBeUndefined();
        expect(result.ANTHROPIC_API_KEY).not.toBe('sk-ant-shell-fallback');
      } finally {
        oauthSpy.mockRestore();
        if (previous === undefined) delete process.env.ANTHROPIC_FALLBACK_API_KEY;
        else process.env.ANTHROPIC_FALLBACK_API_KEY = previous;
      }
    });

    it("'api-key' runs a login primary on the fallback key, without reading the login", async () => {
      fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_FALLBACK_API_KEY=sk-ant-fallback\n', { mode: 0o600 });
      const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(presentToken);
      try {
        const result = await buildIsolatedEnvWithFreshOAuth(true, { standIn: 'api-key' });
        expect(result.ANTHROPIC_API_KEY).toBe('sk-ant-fallback');
        expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
        expect(result.ANTHROPIC_FALLBACK_API_KEY).toBeUndefined();
        expect(oauthSpy).not.toHaveBeenCalled();
      } finally {
        oauthSpy.mockRestore();
      }
    });

    it("'api-key' keeps the login when no fallback key is set", async () => {
      const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(presentToken);
      try {
        const result = await buildIsolatedEnvWithFreshOAuth(true, { standIn: 'api-key' });
        expect(result.ANTHROPIC_API_KEY).toBeUndefined();
        expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBe('oauth-token');
      } finally {
        oauthSpy.mockRestore();
      }
    });

    it("'api-key' is ignored under a gateway ANTHROPIC_BASE_URL", async () => {
      fs.writeFileSync(
        TEST_ENV_FILE,
        'ANTHROPIC_BASE_URL=https://gateway.example\nANTHROPIC_AUTH_TOKEN=gw-token\nANTHROPIC_FALLBACK_API_KEY=sk-ant-fallback\n',
        { mode: 0o600 },
      );
      const result = await buildIsolatedEnvWithFreshOAuth(true, { standIn: 'api-key' });
      expect(result.ANTHROPIC_AUTH_TOKEN).toBe('gw-token');
      expect(result.ANTHROPIC_API_KEY).toBeUndefined();
    });
  });
});

/**
 * Issue #2357 (defense-in-depth): CLAUDE_CODE_EFFORT_LEVEL /
 * CLAUDE_CODE_ALWAYS_ENABLE_EFFORT must never reach the SDK subprocess. The
 * SDK forwards CLAUDE_CODE_EFFORT_LEVEL as the `effort` Messages API parameter;
 * models that don't support it reject with a permanent HTTP 400. Two layers
 * strip it: BLOCKED_ENV_VARS (buildIsolatedEnv) and the CLAUDE_CODE_* prefix
 * filter (sanitizeEnv). These tests prove BOTH layers independently.
 */
describe('Issue #2357: CLAUDE_CODE_EFFORT_* env-var isolation', () => {
  const ORIGINAL_EFFORT = process.env.CLAUDE_CODE_EFFORT_LEVEL;
  const ORIGINAL_ALWAYS = process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT;

  afterEach(() => {
    if (ORIGINAL_EFFORT === undefined) delete process.env.CLAUDE_CODE_EFFORT_LEVEL;
    else process.env.CLAUDE_CODE_EFFORT_LEVEL = ORIGINAL_EFFORT;
    if (ORIGINAL_ALWAYS === undefined) delete process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT;
    else process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT = ORIGINAL_ALWAYS;
  });

  it('buildIsolatedEnv strips CLAUDE_CODE_EFFORT_LEVEL via BLOCKED_ENV_VARS (layer 1)', () => {
    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'MAX';
    process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT = 'true';

    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(result.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT).toBeUndefined();
  });

  it('sanitizeEnv(buildIsolatedEnv()) strips CLAUDE_CODE_EFFORT_LEVEL (both layers)', () => {
    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'MAX';

    const result = sanitizeEnv(buildIsolatedEnv());

    expect(result.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
  });

  it('sanitizeEnv alone strips CLAUDE_CODE_EFFORT_LEVEL via the CLAUDE_CODE_* prefix (layer 2)', () => {
    const result = sanitizeEnv({ CLAUDE_CODE_EFFORT_LEVEL: 'MAX', PATH: '/usr/bin' });

    expect(result.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    // Unrelated vars survive.
    expect(result.PATH).toBe('/usr/bin');
  });
});

describe('Issue #5346: Observer beta opt-out propagation', () => {
  const ORIGINAL_BETA_OPT_OUT = process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS;
  const ORIGINAL_UNRELATED = process.env.CLAUDE_CODE_RANDOM_OTHER;

  afterEach(() => {
    if (ORIGINAL_BETA_OPT_OUT === undefined) delete process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS;
    else process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = ORIGINAL_BETA_OPT_OUT;
    if (ORIGINAL_UNRELATED === undefined) delete process.env.CLAUDE_CODE_RANDOM_OTHER;
    else process.env.CLAUDE_CODE_RANDOM_OTHER = ORIGINAL_UNRELATED;
  });

  it('carries the documented opt-out through the isolated Observer env without widening CLAUDE_CODE_* access', () => {
    process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS = '1';
    process.env.CLAUDE_CODE_RANDOM_OTHER = 'must-not-reach-observer';

    const result = sanitizeEnv(buildIsolatedEnv(false));

    expect(result.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS).toBe('1');
    expect(result.CLAUDE_CODE_RANDOM_OTHER).toBeUndefined();
    expect(result.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(result.CLAUDE_MEM_INTERNAL).toBe('1');
  });
});

/**
 * Spawn-env discipline (plan 06 Phase 7): every env-bearing subprocess spawn in
 * src/ must sanitize process.env before handing it to the child. This test runs
 * the CI grep check inside the suite so a regression fails `bun test`, not just
 * a separate lint step.
 */
describe('spawn-env discipline (CI guard)', () => {
  it('no spawn site hands raw process.env to a child without sanitizeEnv', () => {
    const violations = findViolations();
    // The scan now reads env blocks declared above a spawn too, which surfaced
    // the two host-boundary spawns whose env is built in an object: the hook
    // runner and the hook launcher hand the host environment to the worker that
    // serves the host, and the check lists them in EXEMPT with that reason.
    // Pinning the set here means any OTHER env-bearing spawn without
    // sanitizeEnv fails this test, not just the check script.
    expect(violations.map(v => v.exemptKey).sort()).toEqual([
      'plugin/scripts/bun-runner.js#spawnOptions',
      'src/launcher/claude-mem-launcher.ts#spawnOptions',
    ]);
    expect(unexemptedViolations(violations)).toEqual([]);
  });

  // The check reads a 10-line window after each spawn, so fixture blocks are
  // spaced further apart than that to be judged one at a time.
  const spacedFixture = (...blocks: string[][]) =>
    blocks.map(block => block.join('\n')).join('\n' + '\n'.repeat(12));

  it('judges a spawn on the nearest declaration above it, not the last one in the file', () => {
    const source = spacedFixture(
      ["import { spawn } from 'child_process';", 'function rawOne() {', '  const options = { env: { ...process.env } };', "  spawn('a', [], options);", '}'],
      ['function sanitizedOne() {', '  const options = { env: sanitizeEnv(process.env) };', "  spawn('b', [], options);", '}'],
    );
    expect(findViolationsInSources([{ file: 'src/fixture.ts', source }])).toEqual([
      { file: 'src/fixture.ts', line: 4, variable: 'options', exemptKey: 'src/fixture.ts#options' },
    ]);
  });

  it('still reports a second raw-env spawn added to an exempt file', () => {
    const source = spacedFixture(
      ["import { spawn } from 'child_process';", 'const spawnOptions = { env: { ...process.env } };', "spawn('bun', [], spawnOptions);"],
      ['const extraOptions = { env: { ...process.env } };', "spawn('other', [], extraOptions);"],
      ["spawn('inline', [], { env: process.env });"],
    );
    const violations = findViolationsInSources([{ file: 'plugin/scripts/bun-runner.js', source }]);
    expect(violations.map(v => v.exemptKey)).toEqual([
      'plugin/scripts/bun-runner.js#spawnOptions',
      'plugin/scripts/bun-runner.js#extraOptions',
      'plugin/scripts/bun-runner.js#inline',
    ]);
    expect(unexemptedViolations(violations).map(v => v.exemptKey)).toEqual([
      'plugin/scripts/bun-runner.js#extraOptions',
      'plugin/scripts/bun-runner.js#inline',
    ]);
  });
});

/**
 * #2753 — buildIsolatedEnv() must stamp the EFFECTIVE CLAUDE_CONFIG_DIR onto
 * the isolated env it hands to the SDK subprocess (precedence: the
 * CLAUDE_MEM_CLAUDE_CONFIG_DIR setting > process.env.CLAUDE_CONFIG_DIR >
 * default), while never touching the WORKER's own module-level
 * paths.CLAUDE_CONFIG_DIR / MARKETPLACE_ROOT constants.
 *
 * paths.ts's own CLAUDE_CONFIG_DIR is frozen at first module evaluation from
 * process.env.CLAUDE_CONFIG_DIR at THAT time (same convention as DATA_DIR
 * elsewhere in this codebase) — mutating process.env.CLAUDE_CONFIG_DIR at
 * test runtime has no effect on it, so these tests exercise the "setting"
 * side of the precedence (the only side that IS re-read live, via
 * SettingsDefaultsManager.loadFromFile on every call) against whatever the
 * frozen CLAUDE_CONFIG_DIR happens to resolve to in this process — the
 * "process.env > default" half of the fallback is covered separately at the
 * pure-function level in tests/shared/oauth-token.test.ts
 * (resolveEffectiveClaudeConfigDir), where it doesn't depend on module-load
 * timing.
 *
 * SettingsDefaultsManager.loadFromFile is a static method — spyOn mutates
 * the class object every importer (including EnvManager.ts) calls through,
 * so mocking it here is observed by buildIsolatedEnv() without touching the
 * real ~/.claude-mem/settings.json. Always restored in afterEach.
 */
describe('#2753: buildIsolatedEnv resolves CLAUDE_CONFIG_DIR for the SDK subprocess only', () => {
  let loadFromFileSpy: ReturnType<typeof spyOn> | undefined;

  function stubConfigDirSetting(value: string): void {
    loadFromFileSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(
      () => ({ ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_CLAUDE_CONFIG_DIR: value }) as any
    );
  }

  afterEach(() => {
    loadFromFileSpy?.mockRestore();
    loadFromFileSpy = undefined;
  });

  it('the CLAUDE_MEM_CLAUDE_CONFIG_DIR setting wins over the frozen CLAUDE_CONFIG_DIR fallback', () => {
    stubConfigDirSetting('/tmp/from-setting');

    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/from-setting');
    expect(result.CLAUDE_CONFIG_DIR).not.toBe(CLAUDE_CONFIG_DIR);
  });

  function withProcessEnvConfigDir(value: string | undefined, run: () => void): void {
    const originalProcessEnvConfigDir = process.env.CLAUDE_CONFIG_DIR;
    if (value === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = value;
    }
    try {
      run();
    } finally {
      if (originalProcessEnvConfigDir === undefined) {
        delete process.env.CLAUDE_CONFIG_DIR;
      } else {
        process.env.CLAUDE_CONFIG_DIR = originalProcessEnvConfigDir;
      }
    }
  }

  it('#4149: with the setting empty and nothing exported, the SDK subprocess gets NO CLAUDE_CONFIG_DIR', () => {
    stubConfigDirSetting('');

    withProcessEnvConfigDir(undefined, () => {
      // Default profile: the variable must be ABSENT so Claude Code reads the
      // bare 'Claude Code-credentials' keychain entry the worker injects under.
      expect(buildIsolatedEnv().CLAUDE_CONFIG_DIR).toBeUndefined();
    });
  });

  // #4149 — Claude Code keys the keychain name on whether CLAUDE_CONFIG_DIR is
  // SET. A user who explicitly exports CLAUDE_CONFIG_DIR=~/.claude logged in
  // under the SUFFIXED entry, so their child must keep the variable (and the
  // worker must read the suffixed entry — see oauth-token.test.ts).
  it('#4149: with the setting empty, an explicit CLAUDE_CONFIG_DIR export of the default dir is still stamped', () => {
    stubConfigDirSetting('');

    withProcessEnvConfigDir(DEFAULT_CLAUDE_CONFIG_DIR, () => {
      const result = buildIsolatedEnv();

      expect(result.CLAUDE_CONFIG_DIR).toBeDefined();
      expect(result.CLAUDE_CONFIG_DIR).toBe(oauthToken.resolveEffectiveClaudeConfigDir(''));
    });
  });

  it('#4149: an empty CLAUDE_CONFIG_DIR export counts as unset, as it does for Claude Code', () => {
    stubConfigDirSetting('');

    withProcessEnvConfigDir('', () => {
      expect(buildIsolatedEnv().CLAUDE_CONFIG_DIR).toBeUndefined();
    });
  });

  // #4149 — regression: a default-profile config dir (the resolved '~/.claude',
  // whether typed as '~/.claude' or already expanded) must leave
  // CLAUDE_CONFIG_DIR ABSENT on the SDK subprocess. Claude Code derives its
  // macOS keychain service name from whether CLAUDE_CONFIG_DIR is SET, so any
  // value here — even the default — sent the child to a suffixed
  // 'Claude Code-credentials-<hash>' entry a normal login never creates, while
  // the worker injects under the bare name (deriveMacKeychainServiceName). Once
  // the access token expired the worker stopped injecting and capture silently
  // stopped for default-profile macOS users.
  it('#4149: stamps NO CLAUDE_CONFIG_DIR on the SDK subprocess for a default-profile setting', () => {
    stubConfigDirSetting('~/.claude');

    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('#4149: a default-dir SETTING deletes a blanket-copied process.env.CLAUDE_CONFIG_DIR', () => {
    // The setting names the profile: `~/.claude` in settings means "my normal
    // profile", so even when the worker inherited CLAUDE_CONFIG_DIR in its own
    // env (and the blanket process.env copy carries it), the child ends up
    // with the variable UNSET.
    stubConfigDirSetting(DEFAULT_CLAUDE_CONFIG_DIR);

    withProcessEnvConfigDir(DEFAULT_CLAUDE_CONFIG_DIR, () => {
      expect(buildIsolatedEnv().CLAUDE_CONFIG_DIR).toBeUndefined();
    });
  });

  it('never touches the worker\'s own paths.CLAUDE_CONFIG_DIR / MARKETPLACE_ROOT module constants, nor the real process.env.CLAUDE_CONFIG_DIR', () => {
    const beforeConfigDir = CLAUDE_CONFIG_DIR;
    const beforeMarketplaceRoot = MARKETPLACE_ROOT;
    // Captured before the call so a regression that ALSO promotes the
    // resolved override onto the real process env (which would leak into
    // every other paths.* consumer in this worker process, not just the
    // isolated subprocess env) is actually caught — `CLAUDE_CONFIG_DIR` /
    // `MARKETPLACE_ROOT` above are frozen module constants that TypeScript
    // `const` semantics make impossible to mutate, so they can't detect that
    // class of leak on their own.
    const beforeProcessEnvConfigDir = process.env.CLAUDE_CONFIG_DIR;

    stubConfigDirSetting('/tmp/subprocess-only-override');
    const result = buildIsolatedEnv();

    // The subprocess env got the override...
    expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/subprocess-only-override');
    // ...but the worker's own frozen module constants did not move at all...
    expect(CLAUDE_CONFIG_DIR).toBe(beforeConfigDir);
    expect(MARKETPLACE_ROOT).toBe(beforeMarketplaceRoot);
    expect(paths.supervisorRegistry()).toContain(paths.dataDir());
    // ...and neither did the real process environment.
    expect(process.env.CLAUDE_CONFIG_DIR).toBe(beforeProcessEnvConfigDir);
  });

  it('buildIsolatedEnvWithFreshOAuth(false) inherits the same CLAUDE_CONFIG_DIR resolution as buildIsolatedEnv', async () => {
    stubConfigDirSetting('/tmp/from-setting-via-fresh-oauth');

    // includeCredentials=false short-circuits before any OAuth/keychain
    // lookup (see buildIsolatedEnvWithFreshOAuth's own early return) — this
    // isolates the CLAUDE_CONFIG_DIR assertion from platform-dependent
    // keychain behavior.
    const result = await buildIsolatedEnvWithFreshOAuth(false);

    expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/from-setting-via-fresh-oauth');
  });

  // Round 3 fix: resolveEffectiveClaudeConfigDir strips a trailing separator,
  // and buildIsolatedEnv resolves through it — so the SDK subprocess never
  // sees a trailing-slash CLAUDE_CONFIG_DIR that would otherwise mismatch the
  // worker's own no-trailing-slash value elsewhere (and, for the darwin
  // keychain lookup, fail the default-vs-suffixed comparison in
  // deriveMacKeychainServiceName).
  it('strips a trailing separator from a CLAUDE_MEM_CLAUDE_CONFIG_DIR setting before stamping it onto the subprocess env', () => {
    stubConfigDirSetting('/tmp/from-setting-with-slash/');

    const result = buildIsolatedEnv();

    expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/from-setting-with-slash');
  });
});

/**
 * plan-19 (#3607) item 4: a long-lived token from `claude setup-token`, put in
 * ~/.claude-mem/.env as CLAUDE_CODE_OAUTH_TOKEN, is an explicit auth source.
 * It is injected on the Claude OAuth path ahead of the credential store, so no
 * spawned child has to refresh an expiring stored login (#5307), while a token
 * inherited from the parent process stays blocked (#2215) and a third-party
 * gateway never receives it (#2375).
 */
describe('plan-19: long-lived CLAUDE_CODE_OAUTH_TOKEN from ~/.claude-mem/.env', () => {
  const LONG_LIVED = 'sk-ant-oat01-long-lived-test-token';
  const storeToken: oauthToken.OAuthTokenResult = { kind: 'present', token: 'store-token', source: 'keychain' };
  const expiredStore: oauthToken.OAuthTokenResult = { kind: 'expired', reason: 'stored login expired', expiresAt: 1 };

  function jwtExpiringAt(expMs: number): string {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${part({ alg: 'none' })}.${part({ exp: Math.floor(expMs / 1000) })}.sig`;
  }

  beforeAll(() => {
    fs.mkdirSync(TEST_DATA_DIR, { recursive: true, mode: 0o700 });
    process.env.CLAUDE_MEM_ENV_FILE = TEST_ENV_FILE;
  });

  afterAll(() => {
    if (ORIGINAL_ENV_FILE === undefined) delete process.env.CLAUDE_MEM_ENV_FILE;
    else process.env.CLAUDE_MEM_ENV_FILE = ORIGINAL_ENV_FILE;
  });

  beforeEach(() => {
    clearEnvFile();
    clearAnthropicEnv();
  });

  afterEach(() => {
    clearEnvFile();
    restoreOriginalEnv();
  });

  it('loads the token from .env and keeps it through a save of another key', () => {
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${LONG_LIVED}\n`, { mode: 0o600 });
    expect(loadClaudeMemEnv().CLAUDE_CODE_OAUTH_TOKEN).toBe(LONG_LIVED);
    expect(hasConfiguredClaudeOAuthToken()).toBe(true);

    saveClaudeMemEnv({ GEMINI_API_KEY: 'gemini-key' });
    expect(loadClaudeMemEnv()).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: LONG_LIVED, GEMINI_API_KEY: 'gemini-key' });
  });

  it('can be saved and cleared like the other credential keys', () => {
    saveClaudeMemEnv({ CLAUDE_CODE_OAUTH_TOKEN: LONG_LIVED });
    expect(loadClaudeMemEnv().CLAUDE_CODE_OAUTH_TOKEN).toBe(LONG_LIVED);
    saveClaudeMemEnv({ CLAUDE_CODE_OAUTH_TOKEN: '' });
    expect(loadClaudeMemEnv().CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(hasConfiguredClaudeOAuthToken()).toBe(false);
  });

  it('is never copied by the sync buildIsolatedEnv (only the OAuth path injects it)', () => {
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${LONG_LIVED}\n`, { mode: 0o600 });
    expect(buildIsolatedEnv().CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('is injected ahead of an expired stored login, so the child never has to refresh it', async () => {
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${LONG_LIVED}\n`, { mode: 0o600 });
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(expiredStore);
    try {
      const result = await buildIsolatedEnvWithFreshOAuth();
      expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBe(LONG_LIVED);
    } finally {
      oauthSpy.mockRestore();
    }
  });

  it('wins over a present stored login too (an explicit source beats a discovered one)', async () => {
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${LONG_LIVED}\n`, { mode: 0o600 });
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(storeToken);
    try {
      expect((await buildIsolatedEnvWithFreshOAuth()).CLAUDE_CODE_OAUTH_TOKEN).toBe(LONG_LIVED);
    } finally {
      oauthSpy.mockRestore();
    }
  });

  it('#2215: a token inherited from the parent process is still not injected', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'stale-parent-token';
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue({ kind: 'absent', reason: 'none' });
    try {
      expect((await buildIsolatedEnvWithFreshOAuth()).CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    } finally {
      oauthSpy.mockRestore();
    }
  });

  it('#2375: is never sent to a third-party gateway configured in .env', async () => {
    fs.writeFileSync(TEST_ENV_FILE, `ANTHROPIC_BASE_URL=https://gateway.example\nCLAUDE_CODE_OAUTH_TOKEN=${LONG_LIVED}\n`, { mode: 0o600 });
    const result = await buildIsolatedEnvWithFreshOAuth();
    expect(result.ANTHROPIC_BASE_URL).toBe('https://gateway.example');
    expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('an .env API key still takes precedence unless a subscription stand-in is requested', async () => {
    fs.writeFileSync(TEST_ENV_FILE, `ANTHROPIC_API_KEY=sk-ant-key\nCLAUDE_CODE_OAUTH_TOKEN=${LONG_LIVED}\n`, { mode: 0o600 });
    const primary = await buildIsolatedEnvWithFreshOAuth();
    expect(primary.ANTHROPIC_API_KEY).toBe('sk-ant-key');
    expect(primary.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();

    const standIn = await buildIsolatedEnvWithFreshOAuth(true, { standIn: 'subscription' });
    expect(standIn.ANTHROPIC_API_KEY).toBeUndefined();
    expect(standIn.CLAUDE_CODE_OAUTH_TOKEN).toBe(LONG_LIVED);
  });

  it('a JWT token past its exp claim falls back to the credential store', async () => {
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${jwtExpiringAt(Date.now() - 60_000)}\n`, { mode: 0o600 });
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(storeToken);
    try {
      expect((await buildIsolatedEnvWithFreshOAuth()).CLAUDE_CODE_OAUTH_TOKEN).toBe('store-token');
    } finally {
      oauthSpy.mockRestore();
    }
  });

  it('a JWT token past its exp claim does not count as configured, so readiness checks match the spawn', () => {
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${jwtExpiringAt(Date.now() - 60_000)}\n`, { mode: 0o600 });
    expect(hasConfiguredClaudeOAuthToken()).toBe(false);
    expect(getAuthMethodDescription()).not.toContain('Long-lived CLAUDE_CODE_OAUTH_TOKEN');
  });

  it('a JWT token still inside its exp claim is used', async () => {
    const live = jwtExpiringAt(Date.now() + 3_600_000);
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${live}\n`, { mode: 0o600 });
    expect(hasConfiguredClaudeOAuthToken()).toBe(true);
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(storeToken);
    try {
      expect((await buildIsolatedEnvWithFreshOAuth()).CLAUDE_CODE_OAUTH_TOKEN).toBe(live);
    } finally {
      oauthSpy.mockRestore();
    }
  });

  it('overrides the stored login of a configured profile, which keeps labelling the run', async () => {
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${LONG_LIVED}\n`, { mode: 0o600 });
    const settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(
      () => ({ ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_CLAUDE_CONFIG_DIR: '/tmp/work-profile' }) as any,
    );
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(storeToken);
    try {
      const result = await buildIsolatedEnvWithFreshOAuth();
      expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBe(LONG_LIVED);
      expect(result.CLAUDE_CONFIG_DIR).toBe('/tmp/work-profile');
      expect(oauthSpy).not.toHaveBeenCalled();
      expect(resolveConfigDirProfileKey()).toContain('work-profile');
    } finally {
      oauthSpy.mockRestore();
      settingsSpy.mockRestore();
    }
  });

  it('never writes the token to the log, whether it is injected or skipped as expired', async () => {
    const expired = jwtExpiringAt(Date.now() - 60_000);
    const logSpies = (['debug', 'info', 'warn', 'error'] as const).map(level => spyOn(logger, level));
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(storeToken);
    try {
      for (const token of [LONG_LIVED, expired]) {
        fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${token}\n`, { mode: 0o600 });
        await buildIsolatedEnvWithFreshOAuth();
        const logged = JSON.stringify(logSpies.flatMap(spy => spy.mock.calls));
        expect(logged).toContain('CLAUDE_CODE_OAUTH_TOKEN');
        expect(logged).not.toContain(token);
      }
    } finally {
      oauthSpy.mockRestore();
      logSpies.forEach(spy => spy.mockRestore());
    }
  });

  it('the auth-method description names the .env token without printing it', () => {
    fs.writeFileSync(TEST_ENV_FILE, `CLAUDE_CODE_OAUTH_TOKEN=${LONG_LIVED}\n`, { mode: 0o600 });
    const description = getAuthMethodDescription();
    expect(description).toContain('~/.claude-mem/.env');
    expect(description).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(description).not.toContain(LONG_LIVED);
  });
});

/**
 * #5400 — the detached worker does not inherit proxy variables that Claude
 * Code only applies from `<Claude config dir>/settings.json` `env`. The
 * observer child is spawned with settingSources: [] and would otherwise
 * connect directly. buildIsolatedEnv fills the missing proxy keys from that
 * file and leaves every other key alone.
 *
 * The config dir is the credential profile buildIsolatedEnv already resolves
 * (CLAUDE_MEM_CLAUDE_CONFIG_DIR setting > CLAUDE_CONFIG_DIR > ~/.claude).
 * paths.CLAUDE_CONFIG_DIR is frozen at module load, so these tests pick the
 * dir through the setting (env override, re-read on every call).
 */
describe('Issue #5400: observer spawn inherits proxy env from Claude settings', () => {
  const configDir = fs.mkdtempSync(join(tmpdir(), 'claude-mem-proxy-settings-'));
  const settingsPath = join(configDir, 'settings.json');
  const dotenvPath = join(configDir, '.env');
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR;
  const originalProfileSetting = process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR;
  const originalDotenv = process.env.CLAUDE_MEM_ENV_FILE;
  const PROXY_KEYS = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'no_proxy',
    'npm_config_proxy',
    'npm_config_https_proxy',
    'npm_config_noproxy',
    'NODE_USE_ENV_PROXY',
    'node_use_env_proxy',
    'NODE_EXTRA_CA_CERTS',
    'NODE_TLS_REJECT_UNAUTHORIZED',
  ] as const;
  const originalProxy = new Map<string, string | undefined>(
    PROXY_KEYS.map(key => [key, process.env[key]]),
  );

  function writeSettings(body: unknown): void {
    fs.writeFileSync(settingsPath, typeof body === 'string' ? body : JSON.stringify(body));
  }

  function restoreProxyEnv(): void {
    for (const [key, value] of originalProxy) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  beforeEach(() => {
    process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR = configDir;
    delete process.env.CLAUDE_CONFIG_DIR;
    for (const key of PROXY_KEYS) delete process.env[key];
    fs.rmSync(settingsPath, { force: true });
    // An empty credentials file of our own, so a developer's real
    // ~/.claude-mem/.env (with ANTHROPIC_API_KEY) cannot change the results.
    fs.writeFileSync(dotenvPath, '', { mode: 0o600 });
    process.env.CLAUDE_MEM_ENV_FILE = dotenvPath;
  });

  afterEach(() => {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
    if (originalProfileSetting === undefined) delete process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_MEM_CLAUDE_CONFIG_DIR = originalProfileSetting;
    if (originalDotenv === undefined) delete process.env.CLAUDE_MEM_ENV_FILE;
    else process.env.CLAUDE_MEM_ENV_FILE = originalDotenv;
    restoreProxyEnv();
  });

  afterAll(() => {
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  it('fills missing proxy keys from the profile settings.json, and sanitizeEnv keeps them', () => {
    const env = {
      HTTP_PROXY: 'http://proxy.example:3128',
      HTTPS_PROXY: 'http://proxy.example:3128',
      ALL_PROXY: 'socks5://proxy.example:1080',
      NO_PROXY: 'localhost,127.0.0.1,::1',
      http_proxy: 'http://proxy.example:3128',
      https_proxy: 'http://proxy.example:3128',
      all_proxy: 'socks5://proxy.example:1080',
      no_proxy: 'localhost,127.0.0.1,::1',
      npm_config_https_proxy: 'http://proxy.example:3128',
      NODE_USE_ENV_PROXY: '1',
      node_use_env_proxy: '1',
      NODE_EXTRA_CA_CERTS: '/trusted/company-ca.pem',
    };
    writeSettings({ env });

    const result = sanitizeEnv(buildIsolatedEnv());

    expect(Object.fromEntries(Object.keys(env).map(key => [key, result[key]]))).toEqual(env);
    expect(result.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(result.CLAUDE_MEM_INTERNAL).toBe('1');
  });

  it('reads the configured directory, not a different one, including a BOM-prefixed file', () => {
    const otherDir = fs.mkdtempSync(join(tmpdir(), 'claude-mem-proxy-other-'));
    try {
      fs.writeFileSync(
        join(otherDir, 'settings.json'),
        JSON.stringify({ env: { HTTPS_PROXY: 'http://other.example:1' } }),
      );
      fs.writeFileSync(
        settingsPath,
        `\uFEFF${JSON.stringify({ env: { HTTPS_PROXY: '  http://chosen.example:9  ' } })}`,
      );

      expect(buildIsolatedEnv().HTTPS_PROXY).toBe('http://chosen.example:9');
    } finally {
      fs.rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('reads the CLAUDE_MEM_CLAUDE_CONFIG_DIR profile, not process.env.CLAUDE_CONFIG_DIR', () => {
    const shellDir = fs.mkdtempSync(join(tmpdir(), 'claude-mem-proxy-shell-'));
    try {
      fs.writeFileSync(
        join(shellDir, 'settings.json'),
        JSON.stringify({ env: { HTTPS_PROXY: 'http://shell-profile.example:1' } }),
      );
      process.env.CLAUDE_CONFIG_DIR = shellDir;
      writeSettings({ env: { HTTPS_PROXY: 'http://chosen-profile.example:2' } });

      expect(buildIsolatedEnv().HTTPS_PROXY).toBe('http://chosen-profile.example:2');
    } finally {
      fs.rmSync(shellDir, { recursive: true, force: true });
    }
  });

  it('does not override a proxy the worker already has, including an explicit empty value', () => {
    process.env.HTTPS_PROXY = 'http://from-worker:1';
    process.env.NO_PROXY = '';
    process.env.NODE_EXTRA_CA_CERTS = '/worker/trusted-ca.pem';
    writeSettings({
      env: {
        HTTPS_PROXY: 'http://from-settings:2',
        HTTP_PROXY: 'http://from-settings:2',
        NO_PROXY: 'localhost',
        NODE_USE_ENV_PROXY: '1',
        NODE_EXTRA_CA_CERTS: '/settings/trusted-ca.pem',
      },
    });

    const result = buildIsolatedEnv();

    expect(result.HTTPS_PROXY).toBe('http://from-worker:1');
    expect(result.NO_PROXY).toBe('');
    expect(result.HTTP_PROXY).toBe('http://from-settings:2');
    expect(result.NODE_USE_ENV_PROXY).toBe('1');
    expect(result.NODE_EXTRA_CA_CERTS).toBe('/worker/trusted-ca.pem');
  });

  it('copies proxy keys only: secrets, CLAUDE_CODE_*, blanks, and non-strings stay out', () => {
    writeSettings({
      env: {
        HTTPS_PROXY: '   ',
        HTTP_PROXY: 1,
        NO_PROXY: 'localhost',
        ANTHROPIC_API_KEY: 'sk-ant-secret',
        CLAUDE_CODE_EFFORT_LEVEL: 'max',
        CLAUDE_CODE_OAUTH_TOKEN: 'should-not-leak',
        PATH: '/from-settings',
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
        NODE_EXTRA_CA_CERTS: '   ',
      },
    });

    const result = buildIsolatedEnv();

    expect(result.HTTPS_PROXY).toBeUndefined();
    expect(result.HTTP_PROXY).toBeUndefined();
    expect(result.NO_PROXY).toBe('localhost');
    expect(result.ANTHROPIC_API_KEY).toBeUndefined();
    expect(result.NODE_EXTRA_CA_CERTS).toBeUndefined();
    expect(result.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
    expect(result.CLAUDE_CODE_EFFORT_LEVEL).toBeUndefined();
    expect(result.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(result.PATH).not.toBe('/from-settings');
  });

  it('ignores a missing file, invalid JSON, a non-object env block, and proxy keys in ~/.claude-mem/.env', () => {
    expect(buildIsolatedEnv().HTTPS_PROXY).toBeUndefined();

    writeSettings('{ not json');
    expect(buildIsolatedEnv().HTTPS_PROXY).toBeUndefined();

    writeSettings({ env: ['HTTPS_PROXY=http://nope'] });
    expect(buildIsolatedEnv().HTTPS_PROXY).toBeUndefined();

    writeSettings({ enabledPlugins: { 'claude-mem@thedotmack': true } });
    expect(buildIsolatedEnv().HTTPS_PROXY).toBeUndefined();

    fs.writeFileSync(dotenvPath, 'HTTPS_PROXY=http://from-dotenv:1\nANTHROPIC_API_KEY=sk-ant-key\n', { mode: 0o600 });
    process.env.CLAUDE_MEM_ENV_FILE = dotenvPath;
    const fromDotenv = buildIsolatedEnv();
    expect(fromDotenv.HTTPS_PROXY).toBeUndefined();
    expect(fromDotenv.ANTHROPIC_API_KEY).toBe('sk-ant-key');
  });
});

/**
 * #6319 — when the credential store held no usable login, the read was logged
 * only at DEBUG, so the INFO log went quiet while every observer call answered
 * "Not logged in". It is a WARN now whenever the child will run on the CLI's
 * own login, and the spawn notes why for the session notice.
 */
describe('#6319: a stored login the observer cannot use is loud', () => {
  const UNREADABLE = 'No Claude Code login could be read for the observer';
  const absentStore: oauthToken.OAuthTokenResult = { kind: 'absent', reason: 'The credential store holds no Claude Code login (macOS keychain service "Claude Code-credentials", account=finn)' };
  const endedStore: oauthToken.OAuthTokenResult = { kind: 'expired', reason: 'The Claude Code login stored in this credential store has ended (loginEnded=time_limit)', loginEnded: 'time_limit' };

  beforeAll(() => {
    fs.mkdirSync(TEST_DATA_DIR, { recursive: true, mode: 0o700 });
    process.env.CLAUDE_MEM_ENV_FILE = TEST_ENV_FILE;
  });

  afterAll(() => {
    if (ORIGINAL_ENV_FILE === undefined) delete process.env.CLAUDE_MEM_ENV_FILE;
    else process.env.CLAUDE_MEM_ENV_FILE = ORIGINAL_ENV_FILE;
  });

  beforeEach(() => {
    clearEnvFile();
    clearAnthropicEnv();
  });

  afterEach(() => {
    clearEnvFile();
    restoreOriginalEnv();
  });

  async function spawnWith(store: oauthToken.OAuthTokenResult, standIn?: 'subscription') {
    const warnSpy = spyOn(logger, 'warn');
    const oauthSpy = spyOn(oauthToken, 'readClaudeOAuthToken').mockResolvedValue(store);
    // An expired result writes the stale-login marker; keep it out of the
    // shared data dir, where later SessionStart tests would read it.
    const dataDirSpy = spyOn(paths, 'dataDir').mockImplementation(() => TEST_DATA_DIR);
    try {
      let unusableLogin: string | null = null;
      const cliRefreshes: Array<number | undefined> = [];
      const env = await buildIsolatedEnvWithFreshOAuth(true, {
        standIn,
        onUnusableLogin: reason => { unusableLogin = reason; },
        onCliRefresh: expiresAt => { cliRefreshes.push(expiresAt); },
      });
      const warnings = warnSpy.mock.calls.map(call => String(call[1]));
      return { env, warnings, unusableLogin, cliRefreshes };
    } finally {
      dataDirSpy.mockRestore();
      oauthSpy.mockRestore();
      warnSpy.mockRestore();
    }
  }

  it('an absent login is a WARN with the reason and the setup-token remedy, and is noted for the notice', async () => {
    const { env, warnings, unusableLogin, cliRefreshes } = await spawnWith(absentStore);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    const warning = warnings.find(message => message.includes(UNREADABLE));
    expect(warning).toContain(absentStore.reason);
    expect(warning).toContain('claude setup-token');
    expect(warning).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(unusableLogin).toBe(absentStore.reason);
    expect(cliRefreshes).toHaveLength(0);
  });

  it('no such WARN when the .env API key stands in for the missing login', async () => {
    fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-standin\n', { mode: 0o600 });
    const { env, warnings, unusableLogin } = await spawnWith(absentStore, 'subscription');
    expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-standin');
    expect(warnings.some(message => message.includes(UNREADABLE))).toBe(false);
    expect(unusableLogin).toBeNull();
  });

  it('#5250: an old login behind an unreadable keychain is noted, writes no /login marker, and is still left to the CLI', async () => {
    const lostKeychain: oauthToken.OAuthTokenResult = {
      kind: 'expired',
      reason: 'macOS keychain lookup failed for service "Claude Code-credentials" (account=a): x; The Claude Code login in the credential store has expired',
      keychainLookupFailed: true,
    };
    const marker = join(TEST_DATA_DIR, 'oauth-stale.marker');
    fs.writeFileSync(marker, 'left over from an earlier expiry');
    const alone = await spawnWith(lostKeychain);
    expect(alone.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(alone.unusableLogin).toBe(lostKeychain.reason);
    expect(alone.cliRefreshes).toHaveLength(0);
    expect(alone.warnings.some(message => message.includes('/login'))).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);

    // The CLI may still renew the file's login, so a stand-in bills it, not the key.
    fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-standin\n', { mode: 0o600 });
    const standIn = await spawnWith(lostKeychain, 'subscription');
    expect(standIn.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('an ended login is noted too, and keeps the .env key a subscription stand-in can use', async () => {
    const alone = await spawnWith(endedStore);
    expect(alone.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(alone.unusableLogin).toBe(endedStore.reason);
    expect(alone.cliRefreshes).toHaveLength(0);

    // An ended login has no refresh token left, so the CLI cannot renew it
    // the way it renews a lapsed one: the key it would have billed stays.
    fs.writeFileSync(TEST_ENV_FILE, 'ANTHROPIC_API_KEY=sk-ant-standin\n', { mode: 0o600 });
    const standIn = await spawnWith(endedStore, 'subscription');
    expect(standIn.env.ANTHROPIC_API_KEY).toBe('sk-ant-standin');
    expect(standIn.unusableLogin).toBeNull();
  });

  it('a spawn that finds the login reports nothing', async () => {
    const { env, warnings, unusableLogin } = await spawnWith({ kind: 'present', token: 'store-token', source: 'keychain' });
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('store-token');
    expect(warnings.some(message => message.includes(UNREADABLE))).toBe(false);
    expect(unusableLogin).toBeNull();
  });

  it('a lapsed (not ended) login is left to the CLI refresh and is not reported', async () => {
    const { unusableLogin, cliRefreshes } = await spawnWith({ kind: 'expired', reason: 'The Claude Code login in the credential store has expired', expiresAt: 1 });
    expect(unusableLogin).toBeNull();
    expect(cliRefreshes).toEqual([1]);
  });
});
