import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { formatMemoryBriefing } from '../../src/npx-cli/install/memory-briefing.js';

const sourceRoot = join(import.meta.dir, '..', '..', 'src');
const pairingId = 'a'.repeat(32);
const secret = 'b'.repeat(48);
const userCode = 'ABCD-2345';
const loginClaim = `/api/pro/trial/claim?${new URLSearchParams({
  pairing: pairingId, product: 'cloud_sync', offer: 'cloud_sync_monthly', login_only: '1',
})}`;
const startBody = {
  pairing_id: pairingId,
  secret,
  user_code: userCode,
  authorization_url: `https://cmem.ai/login?next=${encodeURIComponent(loginClaim)}`,
  checkout_url: `https://cmem.ai/api/pro/trial/claim?${new URLSearchParams({ pairing: pairingId, product: 'cloud_sync', offer: 'cloud_sync_monthly' })}`,
  cloud_sync_offer: 'cloud_sync_monthly',
  cloud_sync_contract: 1,
  poll_interval: 1,
  expires_in: 1800,
};
const offerBody = {
  offer_id: 'cloud_sync_monthly',
  product: 'cloud_sync',
  trial_days: 30,
  card_required: false,
  price_after_trial: { amount_cents: 1200, currency: 'usd', interval: 'month', display: '$12/month' },
  how_to_cancel: 'The trial is set to end on its own. Nothing is charged unless you choose to continue.',
};

function writeFixture(root: string, relative: string, content: string): void {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function runInstall(options: Record<string, unknown>, mode: 'throw' | 'email'): { exitCode: number; stdout: string; stderr: string } {
  const root = mkdtempSync(join(tmpdir(), 'agent-install-flags-'));
  try {
    const source = join(root, 'package');
    for (const [file, content] of Object.entries({
      LICENSE: 'fixture license', NOTICE: 'fixture notice',
      'package.json': JSON.stringify({ name: 'claude-mem', version: '0.0.0-test', dependencies: {} }),
      '.agents/plugins/marketplace.json': '{"name":"codex-fixture"}',
      '.codex-plugin/plugin.json': '{"name":"codex-root-fixture"}',
      '.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'claude-mem', source: './plugin' }] }),
      'plugin/.claude-plugin/plugin.json': '{"name":"claude-mem","version":"0.0.0-test"}',
      'plugin/package.json': '{"name":"claude-mem-plugin","version":"0.0.0-test"}',
      'omp/hooks/claude-mem.ts': 'omp fixture',
      'hermes/provider.py': 'hermes fixture',
    })) writeFixture(source, file, content);
    writeFixture(root, 'data/settings.json', JSON.stringify({ env: { CLAUDE_MEM_WORKER_AUTOSTART: 'false' } }));
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test';
      import { join } from 'path';
      const at = file => join(${JSON.stringify(sourceRoot)}, file);
      const paths = await import(at('npx-cli/utils/paths.js'));
      mock.module(at('npx-cli/utils/paths.js'), () => ({ ...paths,
        npmPackageRootDirectory: () => ${JSON.stringify(source)},
        npmPackagePluginDirectory: () => ${JSON.stringify(join(source, 'plugin'))},
        readPluginVersion: () => '0.0.0-test',
      }));
      mock.module('@clack/prompts', () => ({ password: async () => { console.log('PASSWORD_CALLED'); throw new Error('Unexpected password prompt'); }, text: async () => { console.log('TEXT_CALLED'); throw new Error('prompt'); }, confirm: async () => { throw new Error('prompt'); }, multiselect: async () => { throw new Error('prompt'); }, isCancel: () => false, log: { info() {}, success() {}, warn() {}, error() {}, message() {} }, note() {}, outro() {}, spinner: () => ({ start() {}, stop() {} }) }));
      mock.module(at('npx-cli/install/setup-runtime.js'), () => ({
        ensureBun: async () => ({ bunPath: process.execPath, version: '1-test' }),
        ensureUv: async () => ({ version: '2-test' }), getBunPath: () => process.execPath,
        isInstallCurrent: () => false,
        installPluginDependencies: async () => {},
        provisionTreeSitterCli: async () => {},
        writeInstallMarker: () => {},
      }));
      const launcher = await import(at('launcher/install-launcher.js'));
      mock.module(at('launcher/install-launcher.js'), () => ({ ...launcher,
        ensureLauncherOnPath: () => ({ status: 'already-current', binaryPath: '/fixture/claude-mem' }),
        ensureLocalBinOnShellPath: () => ({ alreadyOnPath: true }),
      }));
      mock.module(at('npx-cli/utils/prune-cache.js'), () => ({ prunePluginCacheSafely: async () => ({ removed: [], failed: [], keptByProcessNameOverride: [] }), describePrunedVersion: version => version, describeProcessNameOverride: () => '' }));
      mock.module(at('npx-cli/install/usage-summary.js'), () => ({ readUsageSummary: async () => null, formatUsageSummaryLines: () => [] }));
      mock.module(at('npx-cli/install/claude-code-version.js'), () => ({ detectClaudeCodeVersion: () => undefined, claudeCodeVersionTooOldWarning: () => null }));
      mock.module(at('shared/worker-spawn-gate.js'), () => ({ holdSpawnLock: async () => () => {}, SPAWN_LOCK_STALE_MS: 1 }));
      mock.module(at('npx-cli/install/npm-install-helper.js'), () => ({
        runNpmStrict: async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }),
        extractEresolveBlock: () => '', isEresolve: () => false, npmErrorCode: () => '',
      }));
      mock.module(at('services/telemetry/cli-telemetry.js'), () => ({ captureCliEvent: async () => {} }));
      mock.module(at('shared/intent-credentials.js'), () => ({ readIntentCredentials: () => null, intentCredentialHeaders: () => ({}) }));
      const mode = ${JSON.stringify(mode)};
      const startBody = ${JSON.stringify(startBody)};
      const offerBody = ${JSON.stringify(offerBody)};
      globalThis.fetch = async (url) => {
        const target = String(url);
        if (mode === 'throw') throw new Error('Unexpected network request ' + target);
        if (target.endsWith('/api/installer/oauth/start')) return Response.json(startBody);
        if (target.endsWith('/api/agent/signup/email')) return Response.json({ status: 'code_sent' });
        if (target.endsWith('/api/public/cloud-sync/offer')) return Response.json(offerBody);
        if (target.endsWith('/api/work-view')) return Response.json({
          goals: { areas: [{ title: 'Ship the terminal signup' }] },
          setup: { work: [{ title: 'Pair the installer' }], scan: { agents: [{ label: 'Cursor', prompts: 12 }] } },
        });
        throw new Error('Unexpected network request ' + target);
      };
      const { runInstallCommand } = await import(at('npx-cli/commands/install.js'));
      await runInstallCommand(${JSON.stringify(options)});
    `], {
      env: {
        ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: join(root, 'claude'),
        CLAUDE_MEM_DATA_DIR: join(root, 'data'), CLAUDE_MEM_ENV_FILE: join(root, 'data', '.env'),
        CLAUDE_MEM_TELEMETRY: '0',
      },
      stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
    });
    return {
      exitCode: child.exitCode,
      stdout: new TextDecoder().decode(child.stdout),
      stderr: new TextDecoder().decode(child.stderr),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('install memory briefing', () => {
  it('prints focus areas from the work-view snapshot and nothing that was not in it', () => {
    const text = formatMemoryBriefing({
      agents: [
        { contentSessionId: 'sess-1', isSubagent: false },
        { contentSessionId: 'sess-1', isSubagent: false },
        { contentSessionId: 'sess-2', isSubagent: true },
      ],
      goals: { areas: [{ title: 'Ship the terminal signup' }, { title: 'Not shown\nsecond line' }] },
      setup: { work: [{ title: 'Pair the installer' }] },
    });
    expect(text).toContain('Memory briefing');
    expect(text).toContain('claude-mem found 1 past session for this project. Focus areas:');
    expect(text).toContain('  (1) Ship the terminal signup');
    expect(text).toContain('  (2) Not shown second line');
    expect(text).not.toContain('Pair the installer');
    expect(text).not.toContain('invented area');
    expect(formatMemoryBriefing({})).toContain('claude-mem found 0 past sessions for this project. Focus areas:');
    expect(formatMemoryBriefing({})).toContain('  none yet');
  });
});

describe('non-interactive install flags', () => {
  it('does not start oauth or invent offer numbers when no email was given', () => {
    const result = runInstall({ noAutoStart: true, yes: true }, 'throw');
    const output = result.stdout + result.stderr;
    expect(result.exitCode, output).toBe(0);
    expect(output).not.toContain('/api/installer/oauth/start');
    expect(output).not.toContain('30 days');
    expect(output).not.toContain('$12');
    expect(output).toContain('Terms could not be loaded');
    expect(output).toContain('Setup summary');
    expect(output).not.toContain('For AI agents');
    expect(output).not.toContain('PASSWORD_CALLED');
    expect(output).not.toContain('TEXT_CALLED');
  });

  it('prints the cmem.ai sign-in link and JSON events without the pairing secret', () => {
    const result = runInstall({ noAutoStart: true, yes: true, email: 'ada@example.com', json: true }, 'email');
    const output = result.stdout + result.stderr;
    expect(result.exitCode, output).toBe(0);
    expect(result.stderr).toContain('Sign in at cmem.ai: https://cmem.ai/login');
    expect(result.stderr).toContain(`Device code (the human reads this): ${userCode}`);
    expect(output).not.toContain(secret);
    expect(result.stdout.trim().split('\n').filter(Boolean).every(line => {
      JSON.parse(line);
      return true;
    })).toBe(true);
    const events = result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    expect(events.some(event => event.event === 'pairing' && event.user_code === userCode && String(event.authorization_url).startsWith('https://cmem.ai/login'))).toBe(true);
    expect(events.some(event => event.event === 'email' && event.status === 'code_sent')).toBe(true);
    expect(events.some(event => event.event === 'briefing' && String(event.text).includes('found 0 past sessions'))).toBe(true);
    expect(events.some(event => event.event === 'setup_summary'
      && event.cloud_sync?.status === 'off'
      && event.cloud_sync?.display === '$12/month'
      && event.cloud_sync?.trial_days === 30
      && event.cloud_sync?.card_required === false
      && event.cloud_sync?.ends_automatically === true
      && event.cloud_sync?.privacy_url === 'https://cmem.ai/privacy'
      && event.cloud_sync?.privacy_summary_url === 'https://cmem.ai/api/public/privacy'
      && String(event.cloud_sync?.data_synced).includes('observations, summaries, prompts'))).toBe(true);
    expect(events.some(event => event.event === 'install_finished')).toBe(true);
  });
});
