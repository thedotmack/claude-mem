/**
 * Issue #7098 — with CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR set, the observer
 * child runs with CLAUDE_CONFIG_DIR pointing at a dir that holds no
 * `.credentials.json`. When the stored login is near expiry, the #6650 skip
 * ("leaving it to the CLI") stopped injecting the still-valid token on the
 * assumption the child can read (and refresh) the store itself — which that
 * child cannot, so every spawn in the window failed with "Not logged in"
 * until some unrelated session refreshed the token.
 *
 * The fix: the skip only applies to children whose CLAUDE_CONFIG_DIR
 * resolves to the credential profile; a transcript-only child gets the
 * still-valid token injected.
 *
 * Hermeticity: CLAUDE_CONFIG_DIR is NOT isolated in the shared test process
 * (see tests/preload.ts), and the scenario needs the DEFAULT credential
 * profile (the transcript-only stamp only applies to it), so each scenario
 * runs in a `bun -e` subprocess whose spawn env pins a temp CLAUDE_CONFIG_DIR
 * (freezing paths.CLAUDE_CONFIG_DIR to it before any src module loads) while
 * the env var itself is deleted before the profile resolves (#4149: explicit
 * = env var set). The stored login is written into that temp profile — never
 * the developer's real ~/.claude, regardless of which test file froze paths
 * first. Pattern: tests/services/sync/chroma-bootstrap-fragments.test.ts.
 */
import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const envManagerUrl = new URL('../../src/shared/EnvManager.ts', import.meta.url).href;
const TOKEN = 'sk-ant-oat01-7098-near-expiry';

function scenarioScript(profileDir: string, transcriptDir: string): string {
  return `
// Static import: hoisted above everything, so paths.CLAUDE_CONFIG_DIR freezes
// from the spawn env (the temp profile dir) while CLAUDE_CONFIG_DIR is still
// set. The delete below then makes the profile resolve as NON-explicit at
// call time (#4149), which is what lets the transcript-only stamp apply.
import { buildIsolatedEnvWithFreshOAuth } from ${JSON.stringify(envManagerUrl)};
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const configDir = process.env.CLAUDE_CONFIG_DIR;
const dataDir = process.env.CLAUDE_MEM_DATA_DIR;
const transcriptDir = ${JSON.stringify(transcriptDir)};

mkdirSync(dataDir, { recursive: true });
writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
  CLAUDE_MEM_CLAUDE_CONFIG_DIR: '',
  CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR: transcriptDir,
}));

// Stored login expiring in 5 minutes — inside the #6650 skip window (15 min).
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, '.credentials.json'), JSON.stringify({
  claudeAiOauth: { accessToken: ${JSON.stringify(TOKEN)}, refreshToken: 'rt-7098', expiresAt: Date.now() + 5 * 60_000 },
}));

// paths.CLAUDE_CONFIG_DIR froze at import (env still set); make the profile
// resolve as NON-explicit at call time.
delete process.env.CLAUDE_CONFIG_DIR;

const env = await buildIsolatedEnvWithFreshOAuth();
process.stdout.write('RESULT:' + JSON.stringify({
  injectedToken: env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
  childConfigDir: env.CLAUDE_CONFIG_DIR ?? null,
}) + '\\n');
process.exit(0);
`;
}

interface ScenarioResult {
  injectedToken: string | null;
  childConfigDir: string | null;
}

/** Spawn one scenario; the caller owns the temp root both paths live under. */
function runScenario(dir: string, profileDir: string, transcriptDir: string): ScenarioResult {
  try {
    const child = Bun.spawnSync([process.execPath, '-e', scenarioScript(profileDir, transcriptDir)], {
      cwd: join(import.meta.dir, '../..'),
      env: {
        ...process.env,
        CLAUDE_MEM_DATA_DIR: join(dir, 'data'),
        CLAUDE_CONFIG_DIR: profileDir,
      },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 30_000,
    });
    if (child.exitCode !== 0) {
      throw new Error(`fixture subprocess exited ${child.exitCode}: ${child.stderr.toString()}`);
    }
    const line = child.stdout.toString().split('\n').find(l => l.startsWith('RESULT:'));
    if (!line) throw new Error(`fixture produced no RESULT line; stdout: ${child.stdout.toString()}`);
    return JSON.parse(line.slice('RESULT:'.length)) as ScenarioResult;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('#7098 — near-expiry stored login vs the transcript-only child', () => {
  it('a transcript-only child that cannot reach the store still gets the near-expiry token injected', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-7098-'));
    const profileDir = join(dir, 'claude-config');
    // A dir distinct from the credential profile: the child cannot see the store.
    const transcriptDir = join(dir, 'observer-claude');

    const result = runScenario(dir, profileDir, transcriptDir);

    expect(result.injectedToken).toBe(TOKEN);
    expect(result.childConfigDir).toBe(transcriptDir);
  });

  it('the #6650 skip still applies when the child runs on the default profile (no transcript dir)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-7098-'));
    const profileDir = join(dir, 'claude-config');

    const result = runScenario(dir, profileDir, '');

    expect(result.injectedToken).toBeNull();
    expect(result.childConfigDir).toBeNull();
  });

  it('a transcript dir that coincides with the credential profile can self-serve, so the skip still applies', () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-7098-'));
    // Same dir as the default profile: the child CAN read (and refresh) the
    // store itself, so #6650 behaves exactly as without the setting.
    const profileDir = join(dir, 'claude-config');

    const result = runScenario(dir, profileDir, profileDir);

    expect(result.injectedToken).toBeNull();
    expect(result.childConfigDir).toBe(profileDir);
  });
});
