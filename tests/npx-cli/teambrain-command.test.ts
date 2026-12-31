import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  backfillFailureMessage,
  buildTeamBrainJoinSettings,
  differentSyncAccountRefusal,
  membershipForChoice,
  parseShareFlags,
  parseTeamBrainInvite,
  resolveTeamBrainUrl,
  TEAMBRAIN_BACKFILL_TIMEOUT_MS,
} from '../../src/npx-cli/commands/teambrain.js';
import { backfillTeamBrain } from '../../src/shared/teambrain.js';
import { joinFailedMessage } from '../../src/npx-cli/commands/install.js';
import {
  MOCK_HUB_URL,
  MOCK_INVITE_TOKEN,
  MOCK_SEAT_SETUP_TOKEN,
  MOCK_SEAT_USER_ID,
  MOCK_TEAM,
  seatReadyBody,
  startTeamBrainMock,
  type TeamBrainMock,
} from '../helpers/teambrain-mock-server.js';

const repoRoot = join(import.meta.dir, '..', '..');
const cliEntry = join(repoRoot, 'src', 'npx-cli', 'index.ts');

describe('parseTeamBrainInvite', () => {
  const origin = 'https://cmem.ai';

  it('takes the token from an invite link or as a bare token, including *.teambrain.dev and ?invite= links', () => {
    expect(parseTeamBrainInvite(`https://cmem.ai/teambrain/app#invite=${MOCK_INVITE_TOKEN}`, origin)).toEqual({ ok: true, token: MOCK_INVITE_TOKEN });
    expect(parseTeamBrainInvite(`https://cmem.ai/teambrain/join?invite=${MOCK_INVITE_TOKEN}`, origin)).toEqual({ ok: true, token: MOCK_INVITE_TOKEN });
    expect(parseTeamBrainInvite(`https://acme.teambrain.dev/teambrain/join#invite=${MOCK_INVITE_TOKEN}`, origin)).toEqual({ ok: true, token: MOCK_INVITE_TOKEN });
    expect(parseTeamBrainInvite(`https://acme.teambrain.dev/teambrain/join?invite=${MOCK_INVITE_TOKEN}`, origin)).toEqual({ ok: true, token: MOCK_INVITE_TOKEN });
    expect(parseTeamBrainInvite(`https://teambrain.dev/teambrain/join#invite=${MOCK_INVITE_TOKEN}`, origin)).toEqual({ ok: true, token: MOCK_INVITE_TOKEN });
    expect(parseTeamBrainInvite(`https://teambrain.ai/teambrain/join#invite=${MOCK_INVITE_TOKEN}`, origin)).toEqual({ ok: true, token: MOCK_INVITE_TOKEN });
    expect(parseTeamBrainInvite(`  ${MOCK_INVITE_TOKEN}\n`, origin)).toEqual({ ok: true, token: MOCK_INVITE_TOKEN });
  });

  it('rejects plain http, lookalike hostnames, non-default ports, and teambrain.dev links against self-hosted origins', () => {
    for (const bad of [
      `http://acme.teambrain.dev/teambrain/join#invite=${MOCK_INVITE_TOKEN}`,
      `https://evilteambrain.dev/teambrain/join#invite=${MOCK_INVITE_TOKEN}`,
      `https://teambrain.dev.evil.com/teambrain/join#invite=${MOCK_INVITE_TOKEN}`,
      `https://acme.teambrain.dev:8443/teambrain/join#invite=${MOCK_INVITE_TOKEN}`,
    ]) {
      expect(parseTeamBrainInvite(bad, origin).ok).toBe(false);
    }
    expect(parseTeamBrainInvite(`https://acme.teambrain.dev/teambrain/join#invite=${MOCK_INVITE_TOKEN}`, 'https://corp.example.com').ok).toBe(false);
  });

  it('refuses a link for another host, naming both', () => {
    const result = parseTeamBrainInvite(`https://teambrain.example.org/teambrain/app#invite=${MOCK_INVITE_TOKEN}`, origin);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('https://teambrain.example.org');
    expect(result.error).toContain('https://cmem.ai');
    expect(result.error).toContain('CMEM_PRO_ORIGIN=https://teambrain.example.org');
  });

  it('refuses links without an invite, garbage and nothing, without echoing the input', () => {
    for (const input of ['https://cmem.ai/teambrain/app', 'https://cmem.ai/teambrain/app#invite=x', 'not an invite at all', '', undefined]) {
      const result = parseTeamBrainInvite(input, origin);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('https://cmem.ai/teambrain/app#invite=');
    }
  });
});

describe('refused joins', () => {
  it("words a refused join with the server's text, else its reason code", () => {
    expect(joinFailedMessage({ reason: 'team_full', message: 'Acme Eng has no free seats.' }))
      .toBe('Could not join the team: Acme Eng has no free seats. (team_full)');
    expect(joinFailedMessage({ reason: 'invite_invalid', message: null }))
      .toBe('Could not join the team: the invite is no longer valid. Ask the team owner for a new invite link. (invite_invalid)');
    expect(joinFailedMessage({ reason: 'unknown', message: null })).toBe('Could not join the team: cmem.ai refused the join.');
    expect(joinFailedMessage({ reason: 'team_full', message: `bad${String.fromCharCode(27)}[2J text` })).not.toContain(String.fromCharCode(27));
  });
});

describe('share flags', () => {
  it('reads --share lists, --share-all, and neither', () => {
    expect(parseShareFlags({ share: ' proj-a, proj-b ,proj-a,, ' })).toEqual({ ok: true, choice: { kind: 'projects', projects: ['proj-a', 'proj-b'] } });
    expect(parseShareFlags({ shareAll: true })).toEqual({ ok: true, choice: { kind: 'all' } });
    expect(parseShareFlags({})).toEqual({ ok: true, choice: null });
  });

  it('rejects both at once and an empty list', () => {
    expect(parseShareFlags({ share: 'a', shareAll: true }).ok).toBe(false);
    expect(parseShareFlags({ share: ' , ' }).ok).toBe(false);
  });

  it('turns a choice into the membership body: null shares everything, none stops sharing', () => {
    expect(membershipForChoice({ kind: 'all' })).toEqual({ broadcasting: true, projects: null });
    expect(membershipForChoice({ kind: 'projects', projects: ['a'] })).toEqual({ broadcasting: true, projects: ['a'] });
    expect(membershipForChoice({ kind: 'none' })).toEqual({ broadcasting: false, projects: [] });
  });
});

describe('join account and settings rules', () => {
  it('refuses an install that syncs as another account, saved or effective, and only then', () => {
    expect(differentSyncAccountRefusal(['', ''], 'user_b')).toBeNull();
    expect(differentSyncAccountRefusal([' user_b ', 'user_b'], 'user_b')).toBeNull();
    const refusal = differentSyncAccountRefusal(['user_a', ''], 'user_b', 'https://cmem.ai');
    expect(refusal).toContain('already syncs memory as another cmem.ai account (user user_a)');
    expect(refusal).toContain('nothing on this install was changed');
    expect(refusal).toContain('--switch-account');
    expect(refusal).toContain('existing local memories stay on this machine and will not upload to the new account');
    expect(refusal).toContain('only new memories created after switching sync to it');
    // An exported variable naming the joining account cannot hide the one settings.json syncs.
    expect(differentSyncAccountRefusal(['user_a', 'user_b'], 'user_b')).toContain('(user user_a)');
  });

  it('prints account ids without control or escape characters', () => {
    const refusal = differentSyncAccountRefusal([`user_a${String.fromCharCode(27)}[31m`], 'user_b');
    expect(refusal).not.toContain(String.fromCharCode(27));
  });

  it('writes the sync connection, the plan and the TeamBrain keys, and no observer or provider key', () => {
    const ready = { userId: 'user_b', setupToken: 'token_b', hubUrl: 'https://sync.cmem.ai', plan: 'teambrain_seat' as const };
    expect(buildTeamBrainJoinSettings(ready, { CLAUDE_MEM_CLOUD_SYNC_USER_ID: '' }, { teambrainUrl: 'https://cmem.ai', teamId: 'team_1' }, 'laptop')).toEqual({
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token_b',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user_b',
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.cmem.ai',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'laptop',
      CLAUDE_MEM_PRO_PLAN: 'teambrain_seat',
      CLAUDE_MEM_TEAMBRAIN_URL: 'https://cmem.ai',
      CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'team_1',
    });
  });

  it('keeps the device of an install that already syncs this account', () => {
    const ready = { userId: 'user_b', setupToken: 'token_b', hubUrl: 'https://sync.cmem.ai', plan: 'pro' as const };
    const updates = buildTeamBrainJoinSettings(ready, { CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user_b' }, { teambrainUrl: 'https://cmem.ai', teamId: 'team_1' }, 'laptop');
    expect(updates).not.toHaveProperty('CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID');
    expect(updates).not.toHaveProperty('CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME');
  });

  it('takes the TeamBrain address from the server, else the paired host, over https only', () => {
    expect(resolveTeamBrainUrl('https://cmem.ai/', 'https://cmem.ai', {})).toEqual({ ok: true, url: 'https://cmem.ai' });
    expect(resolveTeamBrainUrl(null, 'http://localhost:3005', {})).toEqual({ ok: true, url: 'http://localhost:3005' });
    expect(resolveTeamBrainUrl('http://cmem.ai', 'https://cmem.ai', {}).ok).toBe(false);
    expect(resolveTeamBrainUrl('javascript:alert(1)', 'https://cmem.ai', {}).ok).toBe(false);
    expect(resolveTeamBrainUrl('https://user:pass@cmem.ai', 'https://cmem.ai', {}).ok).toBe(false);
  });

  it('allows plain http to an organization host only when CMEM_PRO_ORIGIN names it exactly', () => {
    expect(resolveTeamBrainUrl('http://teambrain.example.org', 'http://teambrain.example.org', { CMEM_PRO_ORIGIN: 'http://teambrain.example.org' }))
      .toEqual({ ok: true, url: 'http://teambrain.example.org' });
    const refused = resolveTeamBrainUrl('http://teambrain.example.org', 'https://cmem.ai', { CMEM_PRO_ORIGIN: 'https://cmem.ai' });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toContain('will not send its sync token there');
  });
});

// ---- `npx claude-mem teambrain …` end to end, against the mock contract ----

let server: TeamBrainMock;
let dataDir: string;
let homeDir: string;
const tempDirs: string[] = [];

const guardrails = { revision: 3, since: 1, rule: { projects: ['proj-a'], repositories: [] } };

beforeAll(async () => {
  server = await startTeamBrainMock();
});

afterAll(async () => {
  await server.stop();
});

beforeEach(() => {
  server.requests.length = 0;
  server.state.oauthStart = null;
  server.state.workerPid = 100;
  server.state.syncConfigured = false;
  server.state.membership = {};
  server.state.leave = {};
  server.state.backfill = {};
  server.state.poll = null;
  server.state.status = null;
  server.state.health = null;
  server.state.sharing = { body: SHARING };
  server.state.sharingSave = null;
  server.state.syncConfiguredAfterRestart = true;
  server.state.syncStatus = null;
  server.state.readyBody = seatReadyBody(server.origin);
  server.state.teams = [{ ...MOCK_TEAM, role: 'member', broadcasting: false, projects: null, seats_used: 2, seat_limit: 5 }];
});

function settingsPath(): string {
  return join(dataDir, 'settings.json');
}

function readSettingsFile(): Record<string, string> {
  return JSON.parse(readFileSync(settingsPath(), 'utf-8'));
}

async function runCli(
  args: string[],
  initialSettings?: Record<string, string> | string,
  extraEnv: Record<string, string> = {},
  dataFiles: Record<string, string> = {},
): Promise<{ exitCode: number; output: string }> {
  dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-teambrain-cli-'));
  homeDir = mkdtempSync(join(tmpdir(), 'claude-mem-teambrain-home-'));
  tempDirs.push(dataDir, homeDir);
  if (initialSettings !== undefined) {
    writeFileSync(settingsPath(), typeof initialSettings === 'string' ? initialSettings : JSON.stringify(initialSettings, null, 2));
  }
  for (const [name, text] of Object.entries(dataFiles)) writeFileSync(join(dataDir, name), text);
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    CLAUDE_MEM_DATA_DIR: dataDir,
    CMEM_PRO_ORIGIN: server.origin,
    CLAUDE_MEM_WORKER_PORT: String(server.port),
    CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
    CLAUDE_MEM_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
  };
  for (const key of ['CLAUDE_MEM_TEAMBRAIN_URL', 'CLAUDE_MEM_TEAMBRAIN_TEAM_ID', 'CLAUDE_MEM_CLOUD_SYNC_TOKEN', 'CLAUDE_MEM_CLOUD_SYNC_USER_ID', 'CLAUDE_MEM_CLOUD_SYNC_HUB_URL', 'CLAUDE_MEM_PRO_PLAN', 'CI']) {
    delete env[key];
  }
  Object.assign(env, extraEnv);
  const child = Bun.spawn([process.execPath, cliEntry, ...args], {
    cwd: repoRoot,
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  // Bun's styleText colors even a pipe (Node's does not); compare the words.
  return { exitCode: await child.exited, output: (stdout + stderr).replace(ANSI_ESCAPE, '') };
}

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

function cleanup(): void {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

afterEach(cleanup);

const OWN_OBSERVER = {
  CLAUDE_MEM_PROVIDER: 'gemini',
  CLAUDE_MEM_GEMINI_API_KEY: 'personal-gemini-key',
  CLAUDE_MEM_OPENROUTER_BASE_URL: '',
  CLAUDE_MEM_OPENROUTER_API_KEY: '',
  CLAUDE_MEM_PRO_MEMORY_KEY: '',
};

const JOINED = {
  ...OWN_OBSERVER,
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
  CLAUDE_MEM_CLOUD_SYNC_HUB_URL: MOCK_HUB_URL,
};

const SHARING = {
  configured: true, chosen: true, team: MOCK_TEAM, projects: ['proj-a'], folders: [{ key: 'proj-a', label: 'proj-a' }],
  apps: [
    { key: 'linear', label: 'Linear', projects: ['proj-a'], accounts: [], local: false, choice: 'included' },
    { key: 'slack', label: 'Slack', projects: ['proj-a', 'proj-b'], accounts: [], local: false, choice: 'left_out' },
    { key: 'notion', label: 'Notion', projects: ['proj-b'], accounts: [], local: false, choice: null },
  ],
};
const saved = () => server.requestsTo('/api/teambrain/sharing').filter(request => request.method === 'POST').map(request => request.body);

describe('one-command TeamBrain install', () => {
  const install = ['install', '--teambrain'];
  it('pairs once, loads included sync and provisions just the approved team without a separate checkout', async () => {
    const { exitCode, output } = await runCli([...install, MOCK_INVITE_TOKEN], OWN_OBSERVER);
    expect(exitCode, output).toBe(0);
    expect(server.requestsTo('/api/installer/oauth/start')).toHaveLength(1);
    expect(server.requestsTo('/api/installer/oauth/start')[0].body).toMatchObject({ source: 'teambrain_join', team_invite: MOCK_INVITE_TOKEN });
    expect(server.requestsTo('/api/pro/trial/poll')).toHaveLength(1);
    expect(readSettingsFile()).toMatchObject({ ...JOINED, CLAUDE_MEM_PRO_PLAN: 'teambrain_seat',
      CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id, CLAUDE_MEM_TEAMBRAIN_URL: server.origin });
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(1);
    expect(server.requestsTo('/api/sync/status').length).toBeGreaterThan(0);
    expect(saved()).toEqual([{ defaults: 'join', userId: MOCK_SEAT_USER_ID, origin: server.origin, teamId: MOCK_TEAM.id }]);
    expect(server.requestsTo('/api/sync/setup/import-prompts')).toHaveLength(0);
    expect(output).not.toContain(MOCK_INVITE_TOKEN);
    expect(output).not.toContain(MOCK_SEAT_SETUP_TOKEN);
  }, 30000);

  it('discovers the sole active membership for a previously accepted seat with no new invite', async () => {
    delete server.state.readyBody.team;
    const { exitCode, output } = await runCli(install, OWN_OBSERVER);
    expect(exitCode, output).toBe(0);
    expect(output).not.toContain('trial=7');
    expect(readSettingsFile()).toMatchObject({ ...JOINED, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id });
    expect(saved()).toHaveLength(1);
  }, 30000);

  it('keeps cloud sync and device identity with --no-share and does not change a configured provider', async () => {
    server.state.syncConfigured = true;
    const original = { ...JOINED, CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'existing', CLAUDE_MEM_PRO_PLAN: 'teambrain_seat' };
    const { exitCode, output } = await runCli([...install, '--no-share'], original);
    expect(exitCode, output).toBe(0);
    expect(readSettingsFile()).toMatchObject(original);
    expect(saved()).toHaveLength(0);
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(0);
    expect(server.requestsTo('/api/installer/oauth/start')).toHaveLength(0);
  });

  it('saves credentials on multi-team install, lists teams with --team <id>, and finishes on rerun without a second sign-in', async () => {
    delete server.state.readyBody.team;
    server.state.teams.push({ ...server.state.teams[0], id: 'team_2', name: 'Beta Ops' });
    const first = await runCli(install, OWN_OBSERVER);
    expect(first.exitCode).toBe(1);
    expect(first.output).toContain('Acme Eng (team_1)');
    expect(first.output).toContain('Beta Ops (team_2)');
    expect(first.output).toContain('npx claude-mem install --teambrain --team');
    expect(first.output).not.toContain('Fatal error:');
    const savedAfterFirst = readSettingsFile();
    expect(savedAfterFirst).toMatchObject({
      ...JOINED,
      CLAUDE_MEM_PRO_PLAN: 'teambrain_seat',
      CLAUDE_MEM_TEAMBRAIN_URL: server.origin,
      CLAUDE_MEM_TEAMBRAIN_TEAM_ID: '',
    });
    expect(saved()).toHaveLength(0);

    // Follow-up command reuses saved credentials with zero new OAuth pairing, restarts worker, and completes.
    server.requests.length = 0;
    server.state.syncConfigured = false;
    server.state.sharingSave = { body: { ...SHARING, team: { id: 'team_2', name: 'Beta Ops' }, projects: ['tb-sample'] } };
    const second = await runCli([...install, '--team', 'team_2'], savedAfterFirst);
    expect(second.exitCode, second.output).toBe(0);
    expect(server.requestsTo('/api/installer/oauth/start')).toHaveLength(0);
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(1);
    expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe('team_2');
    expect(saved()).toEqual([{ defaults: 'join', userId: MOCK_SEAT_USER_ID, origin: server.origin, teamId: 'team_2' }]);
  }, 30000);

  it('rejects cross-account and invalid invitations without modifying settings', async () => {
    expect((await runCli([...install, MOCK_INVITE_TOKEN], { ...JOINED, CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'different' })).exitCode).toBe(1);
    expect(readSettingsFile().CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe('different');
    expect((await runCli([...install, 'bad'], OWN_OBSERVER)).exitCode).toBe(1);
    expect((await runCli([...install, '--share-all'], OWN_OBSERVER)).exitCode).toBe(1);
    expect(saved()).toHaveLength(0);
  }, 30000);

  it('tolerates an older worker that rejects defaults on /api/teambrain/sharing (HTTP 400/404)', async () => {
    for (const status of [400, 404]) {
      server.state.sharing = status === 404 ? null : { body: SHARING };
      server.state.sharingSave = status === 404 ? null : { status: 400, body: { error: 'Invalid request body' } };
      const { exitCode, output } = await runCli([...install, MOCK_INVITE_TOKEN], OWN_OBSERVER);
      expect(exitCode, output).toBe(0);
      expect(output).toContain(`HTTP ${status}`);
      expect(output).toContain('TeamBrain setup complete for Acme Eng');
      expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe(MOCK_TEAM.id);
    }
  }, 30000);

  it('verifies canonical https://sync.cmem.ai via POST /api/sync/setup/verify with UUID account', async () => {
    const uuidUser = '11111111-1111-4111-8111-111111111111';
    const prevExpected = server.state.expectedUserId;
    server.state.expectedUserId = uuidUser;
    server.state.readyBody = {
      ...seatReadyBody(server.origin),
      user_id: uuidUser,
      hub_url: 'https://sync.cmem.ai',
    };
    try {
      const { exitCode, output } = await runCli([...install, MOCK_INVITE_TOKEN], OWN_OBSERVER);
      expect(exitCode, output).toBe(0);
      const verifyCalls = server.requestsTo('/api/sync/setup/verify');
      expect(verifyCalls).toHaveLength(1);
      expect(verifyCalls[0].body).toEqual({ expectedAccount: uuidUser });
      expect(readSettingsFile().CLAUDE_MEM_CLOUD_SYNC_HUB_URL).toBe('https://sync.cmem.ai');
    } finally {
      server.state.expectedUserId = prevExpected;
    }
  }, 30000);

  it('never reports completion or enables sharing when the hub is unreachable', async () => {
    server.state.syncStatus = { body: { configured: true, hub: { reachable: false } } };
    const { exitCode, output } = await runCli([...install, MOCK_INVITE_TOKEN], OWN_OBSERVER);
    expect(exitCode).toBe(1);
    expect(output).not.toContain('TeamBrain setup complete');
    expect(saved()).toHaveLength(0);
  }, 30000);

  it('teambrain join saves redeemed credentials before runtime bootstrap on server/remote/autostart-off setups', async () => {
    // 1. Server runtime
    const serverRun = await runCli(
      ['teambrain', 'join', MOCK_INVITE_TOKEN],
      { ...OWN_OBSERVER, CLAUDE_MEM_RUNTIME: 'server' },
    );
    expect(serverRun.exitCode, serverRun.output).toBe(0);
    expect(readSettingsFile()).toMatchObject({
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
      CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
    });

    // 2. Autostart disabled + stopped worker (closed port)
    const closedPort = (() => {
      const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
      const port = probe.port;
      probe.stop(true);
      return port;
    })();
    const autostartOff = await runCli(
      ['teambrain', 'join', MOCK_INVITE_TOKEN],
      { ...OWN_OBSERVER, CLAUDE_MEM_WORKER_AUTOSTART: 'false' },
      { CLAUDE_MEM_WORKER_PORT: String(closedPort) },
    );
    expect(autostartOff.exitCode, autostartOff.output).toBe(0);
    expect(readSettingsFile()).toMatchObject({
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
      CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
    });
    expect(autostartOff.output).toContain('Joined Acme Eng');
  }, 30000);

  it('install --teambrain saves redeemed credentials before runtime bootstrap even when runtime setup fails', async () => {
    const closedPort = (() => {
      const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
      const port = probe.port;
      probe.stop(true);
      return port;
    })();
    const failedRuntime = await runCli(
      [...install, MOCK_INVITE_TOKEN],
      { ...OWN_OBSERVER, CLAUDE_MEM_WORKER_AUTOSTART: 'false' },
      { CLAUDE_MEM_WORKER_PORT: String(closedPort) },
    );
    expect(failedRuntime.exitCode).toBe(1);
    expect(failedRuntime.output).toContain('externally managed worker');
    expect(readSettingsFile()).toMatchObject({
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
      CLAUDE_MEM_PRO_PLAN: 'teambrain_seat',
      CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
      CLAUDE_MEM_TEAMBRAIN_URL: server.origin,
    });
  }, 30000);
});

describe('npx claude-mem teambrain join', () => {
  for (const status of [403, 500]) {
    it(`activates the saved sync connection even when optional sharing returns HTTP ${status}`, async () => {
      server.state.sharingSave = { status, body: { error: 'Sharing could not be enabled.' } };
      const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN, '--share-all'], OWN_OBSERVER);

      expect(exitCode, output).toBe(1);
      expect(readSettingsFile().CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe(MOCK_SEAT_SETUP_TOKEN);
      expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe(MOCK_TEAM.id);
      expect(server.requestsTo('/api/admin/restart')).toHaveLength(1);
      expect(server.state.syncConfigured).toBe(true);
      expect(output).toContain('Cloud sync is on');
      expect(output).toContain('Sharing could not be enabled.');
      expect(output).not.toContain('Sharing every project');
      expect(output).not.toContain(MOCK_SEAT_SETUP_TOKEN);
    }, 30_000);
  }

  it('does not restart an unchanged sync connection when optional sharing fails', async () => {
    server.state.sharingSave = { status: 500, body: { error: 'sharing_failed' } };
    const { exitCode } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN, '--share-all'], JOINED);
    expect(exitCode).toBe(1);
    expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe(MOCK_TEAM.id);
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(0);
  }, 30_000);

  it('pairs with the invite, writes only sync and TeamBrain settings, shares the flagged projects and restarts the worker', async () => {
    const { exitCode, output } = await runCli(['teambrain', 'join', `${server.origin}/teambrain/app#invite=${MOCK_INVITE_TOKEN}`, '--share', 'proj-a,proj-b'], OWN_OBSERVER);
    expect(exitCode, output).toBe(0);

    const [start] = server.requestsTo('/api/installer/oauth/start');
    expect(start.body).toMatchObject({ source: 'teambrain_join', team_invite: MOCK_INVITE_TOKEN });

    const settings = readSettingsFile();
    expect(settings).toEqual({
      ...OWN_OBSERVER,
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: MOCK_SEAT_SETUP_TOKEN,
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: MOCK_HUB_URL,
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: expect.any(String),
      CLAUDE_MEM_PRO_PLAN: 'teambrain_seat',
      CLAUDE_MEM_TEAMBRAIN_URL: server.origin,
      CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
    });
    expect(output).toContain('Sign in, then approve this device on the page to join the team:');

    expect(saved()).toEqual([{ teamId: MOCK_TEAM.id, projects: ['proj-a', 'proj-b'], apps: {} }]);

    expect(server.requestsTo('/api/admin/restart')).toHaveLength(1);
    expect(output).toContain('Joined Acme Eng');
    expect(output).toContain('Sharing proj-a, proj-b with Acme Eng');
    expect(output).toContain('Cloud sync is on');
    expect(output).not.toContain(MOCK_SEAT_SETUP_TOKEN);
  }, 30_000);

  it('shares nothing when the worker cannot keep apps out, on joining or on a first share', async () => {
    server.state.sharing = null;
    const joined = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN, '--share-all'], OWN_OBSERVER);
    expect(joined.exitCode).toBe(1);
    expect(joined.output).toContain('Nothing is shared.');
    const first = await runCli(['teambrain', 'share', '--share-all'], readSettingsFile());
    expect(first.exitCode).toBe(1);
    expect(server.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
  }, 30_000);

  it.skipIf(process.platform === 'win32')('opens the sharing page in a terminal without auto-sharing, or asks there when a local API token would keep the page from loading', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'claude-mem-teambrain-bin-'));
    const opened = join(bin, 'opened');
    for (const name of ['open', 'xdg-open']) writeFileSync(join(bin, name), `#!/bin/sh\necho "$@" >> '${opened}'\n`, { mode: 0o755 });
    const joinInTerminal = async (settings: Record<string, string>, until: string) => {
      rmSync(opened, { force: true });
      dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-teambrain-cli-'));
      homeDir = mkdtempSync(join(tmpdir(), 'claude-mem-teambrain-home-'));
      tempDirs.push(dataDir, homeDir);
      writeFileSync(settingsPath(), JSON.stringify(settings));
      const env: Record<string, string | undefined> = { ...process.env, HOME: homeDir, CLAUDE_MEM_DATA_DIR: dataDir, CMEM_PRO_ORIGIN: server.origin,
        CLAUDE_MEM_WORKER_PORT: String(server.port), CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_TELEMETRY: '0', DO_NOT_TRACK: '1',
        DISPLAY: ':0', TERM: 'xterm', PATH: `${bin}:${process.env.PATH}` };
      for (const key of ['CI', 'SSH_CONNECTION', 'SSH_TTY', 'CLAUDE_MEM_TEAMBRAIN_URL', 'CLAUDE_MEM_TEAMBRAIN_TEAM_ID', 'CLAUDE_MEM_CLOUD_SYNC_TOKEN', 'CLAUDE_MEM_CLOUD_SYNC_USER_ID']) delete env[key];
      let screen = '';
      const child = Bun.spawn([process.execPath, cliEntry, 'teambrain', 'join', MOCK_INVITE_TOKEN], { cwd: repoRoot, env,
        terminal: { cols: 200, rows: 50, data: (_terminal, bytes) => { screen += new TextDecoder().decode(bytes); } } });
      let signingIn = false;
      for (let n = 0; n < 200 && !screen.includes(until); n++) {
        if (!signingIn && screen.includes('Hit return')) { signingIn = true; child.terminal!.write('\r'); }
        await Bun.sleep(50);
      }
      await Bun.sleep(200);
      child.kill();
      await child.exited;
      return { screen: screen.replace(ANSI_ESCAPE, ''), opened: existsSync(opened) ? readFileSync(opened, 'utf-8') : '' };
    };
    try {
      expect((await joinInTerminal(OWN_OBSERVER, 'Nothing is shared until you save')).opened).toContain(`view=teambrain&team_id=${MOCK_TEAM.id}`);
      const withToken = await joinInTerminal({ ...OWN_OBSERVER, CLAUDE_MEM_LOCAL_API_TOKEN: 'local-secret' }, 'Share which projects');
      expect(withToken.opened).not.toContain('view=teambrain');
      expect(withToken.screen).toContain('Share which projects');
      expect(withToken.screen).not.toContain('local-secret');
      expect(saved()).toEqual([]);
    } finally { rmSync(bin, { recursive: true, force: true }); }
  }, 60_000);

  it('starts a new member with no connected app included, whatever was used in the shared projects', async () => {
    server.state.sharing = { body: { configured: true, chosen: false, team: MOCK_TEAM, projects: [], folders: [],
      apps: [{ key: 'slack', label: 'Slack', projects: ['proj-a'], accounts: [], local: false, choice: null }] } };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN, '--share', 'proj-a'], OWN_OBSERVER);
    expect(exitCode, output).toBe(0);
    const [save] = server.requestsTo('/api/teambrain/sharing').filter(request => request.method === 'POST');
    expect(save.body).toEqual({ teamId: MOCK_TEAM.id, projects: ['proj-a'], apps: {} });
  }, 30_000);

  it('keeps sharing off on non-interactive bare join without --defaults', async () => {
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], OWN_OBSERVER);
    expect(exitCode, output).toBe(0);
    expect(saved()).toEqual([]);
    expect(server.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
    expect(output).toContain('Not sharing any projects yet');
  }, 30_000);

  it('shares starter folders with human folder names when join --defaults is passed', async () => {
    const keys = ['tb-0123456789abcdef-decisions', 'tb-0123456789abcdef-product'];
    server.state.sharingSave = {
      body: {
        ...SHARING,
        projects: keys,
        folders: [
          { key: keys[0], label: 'Decisions', project: keys[0] },
          { key: keys[1], label: 'Product', project: keys[1] },
        ],
      },
    };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN, '--defaults'], OWN_OBSERVER);
    expect(exitCode, output).toBe(0);
    expect(saved()).toEqual([{ teamId: MOCK_TEAM.id, defaults: 'join', userId: MOCK_SEAT_USER_ID, origin: server.origin }]);
    expect(output).toContain('Sharing Decisions, Product with Acme Eng');
    expect(output).not.toContain('tb-0123456789abcdef');
    expect(server.requestsTo('/api/teambrain/cli/backfill')).toHaveLength(0);
  }, 30_000);

  it('lets a member who already joined start defaults without a second invite and prints folder names', async () => {
    const keys = ['tb-0123456789abcdef-decisions', 'tb-0123456789abcdef-engineering'];
    server.state.sharingSave = { body: { ...SHARING, projects: keys, folders: [] } };
    const { exitCode, output } = await runCli(['teambrain', 'share', '--defaults', '--team', MOCK_TEAM.id],
      { ...JOINED, CLAUDE_MEM_TEAMBRAIN_URL: server.origin });
    expect(exitCode, output).toBe(0);
    expect(saved()).toEqual([{ teamId: MOCK_TEAM.id, defaults: 'enable', userId: MOCK_SEAT_USER_ID, origin: server.origin }]);
    expect(output).toContain('Sharing Decisions, Engineering with Acme Eng');
    expect(output).not.toContain('tb-0123456789abcdef');
  }, 30_000);

  it('succeeds with exit 0 and a warning on join --defaults when the local worker is older (404/400) or stopped', async () => {
    for (const status of [404, 400]) {
      server.state.sharingSave = status === 404 ? null : { status, body: { error: 'Invalid request body' } };
      server.state.sharing = status === 404 ? null : { body: SHARING };
      const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN, '--defaults'], OWN_OBSERVER);
      expect(exitCode, output).toBe(0);
      expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe(MOCK_TEAM.id);
      expect(output).toContain('Joined Acme Eng');
      expect(output).toContain(`HTTP ${status}`);
      expect(output).toContain(`npx claude-mem teambrain share --defaults --team ${MOCK_TEAM.id}`);
    }

    // Stopped/unreachable local worker (unused loopback port).
    const closedPort = (() => {
      const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
      const port = probe.port;
      probe.stop(true);
      return port;
    })();
    const stopped = await runCli(
      ['teambrain', 'join', MOCK_INVITE_TOKEN, '--defaults'],
      OWN_OBSERVER,
      { CLAUDE_MEM_WORKER_PORT: String(closedPort) },
    );
    expect(stopped.exitCode, stopped.output).toBe(0);
    expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe(MOCK_TEAM.id);
    expect(stopped.output).toContain('Joined Acme Eng');
    expect(stopped.output).toContain('npx claude-mem start');
    expect(stopped.output).toContain(`npx claude-mem teambrain share --defaults --team ${MOCK_TEAM.id}`);

    // Explicit `share --defaults` still fails when the worker is stopped.
    const shareStopped = await runCli(
      ['teambrain', 'share', '--defaults', '--team', MOCK_TEAM.id],
      { ...JOINED, CLAUDE_MEM_TEAMBRAIN_URL: server.origin },
      { CLAUDE_MEM_WORKER_PORT: String(closedPort) },
    );
    expect(shareStopped.exitCode).toBe(1);
  }, 30_000);

  it('never changes the observer or provider for a Pro account and honors --no-share', async () => {
    server.state.readyBody = {
      ...server.state.readyBody,
      plan: 'pro',
      memory_key: 'cm_pro_MEMORY_KEY_MUST_NOT_BE_WRITTEN',
      memory_base_url: `${server.origin}/api/inference/v1`,
      memory_model: 'cmem-observer',
    };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN, '--no-share'], OWN_OBSERVER);
    expect(exitCode, output).toBe(0);
    const settings = readSettingsFile();
    expect(settings.CLAUDE_MEM_PROVIDER).toBe('gemini');
    expect(settings.CLAUDE_MEM_PRO_PLAN).toBe('pro');
    expect(settings.CLAUDE_MEM_PRO_MEMORY_KEY).toBe('');
    expect(JSON.stringify(settings)).not.toContain('cm_pro_MEMORY_KEY_MUST_NOT_BE_WRITTEN');
    expect(server.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
    expect(saved()).toEqual([]);
  }, 30_000);

  it('refuses an install that already syncs as another account and changes nothing', async () => {
    const otherAccount = {
      ...OWN_OBSERVER,
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'other-token',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user_other',
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: MOCK_HUB_URL,
    };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN, '--share-all'], otherAccount);
    expect(exitCode).toBe(1);
    expect(output).toContain('already syncs memory as another cmem.ai account (user user_other)');
    expect(readSettingsFile()).toEqual(otherAccount);
    expect(server.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(0);
  }, 30_000);

  it('switches accounts when --switch-account is passed, clears teambrain-apps.json, and restarts the worker', async () => {
    const otherAccount = {
      ...OWN_OBSERVER,
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'other-token',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user_other',
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: MOCK_HUB_URL,
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'old-device-id',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'old-device',
    };
    const staleApps = JSON.stringify({
      version: 1, teams: ['old_team'], projects: ['old-proj'], checkedAt: 1,
      apps: { slack: { label: 'Slack', included: false } }, asks: {},
    });
    const beforeSwitch = Date.now();
    const { exitCode, output } = await runCli(
      ['teambrain', 'join', MOCK_INVITE_TOKEN, '--switch-account'],
      otherAccount,
      {},
      { 'teambrain-apps.json': staleApps },
    );
    const afterSwitch = Date.now();
    expect(exitCode, output).toBe(0);
    expect(output).toContain('Switching this install from user user_other to user');
    expect(output).toContain('Existing local memories stay on this machine and will not upload to the new account; only new memories created after switching sync to it.');
    expect(output).toContain('Joined Acme Eng');
    const settings = readSettingsFile();
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe(MOCK_SEAT_USER_ID);
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe(MOCK_SEAT_SETUP_TOKEN);
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID).toBe('');
    expect(settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe(MOCK_TEAM.id);
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH).toMatch(/^\d+$/);
    expect(Number(settings.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH)).toBeGreaterThanOrEqual(beforeSwitch);
    expect(Number(settings.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH)).toBeLessThanOrEqual(afterSwitch);
    expect(existsSync(join(dataDir, 'teambrain-apps.json'))).toBe(false);
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(1);
  }, 30_000);

  it('persists upload boundary when joining as a different user after a seat-only leave, and omits it on same-user rejoin', async () => {
    const afterLeaveOther = {
      ...OWN_OBSERVER,
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: '',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: '',
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: '',
      CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID: 'user_previous',
    };
    const diffJoin = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], afterLeaveOther);
    expect(diffJoin.exitCode, diffJoin.output).toBe(0);
    const diffSettings = readSettingsFile();
    expect(diffSettings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe(MOCK_SEAT_USER_ID);
    expect(diffSettings.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH).toMatch(/^\d+$/);
    expect(diffSettings.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID).toBe('');

    const afterLeaveSame = {
      ...OWN_OBSERVER,
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: '',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: '',
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: '',
      CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID: MOCK_SEAT_USER_ID,
    };
    const sameJoin = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], afterLeaveSame);
    expect(sameJoin.exitCode, sameJoin.output).toBe(0);
    const sameSettings = readSettingsFile();
    expect(sameSettings.CLAUDE_MEM_CLOUD_SYNC_USER_ID).toBe(MOCK_SEAT_USER_ID);
    expect(sameSettings.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH).toBeUndefined();
    expect(sameSettings.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID).toBe('');
  }, 30_000);

  it('refuses --switch-account when CLAUDE_MEM_CLOUD_SYNC_USER_ID is overridden in the environment', async () => {
    const { exitCode, output } = await runCli(
      ['teambrain', 'join', MOCK_INVITE_TOKEN, '--switch-account'],
      OWN_OBSERVER,
      { CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'env_other_user' },
    );
    expect(exitCode).toBe(1);
    expect(output).toContain('CLAUDE_MEM_CLOUD_SYNC_USER_ID is set in your environment');
  }, 30_000);

  it('refuses when settings.json names another account even if the environment names this one', async () => {
    const otherAccountOnDisk = { ...OWN_OBSERVER, CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user_other' };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], otherAccountOnDisk, {
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: MOCK_SEAT_USER_ID,
    });
    expect(exitCode).toBe(1);
    expect(output).toContain('(user user_other)');
    expect(readSettingsFile()).toEqual(otherAccountOnDisk);
    expect(server.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
  }, 30_000);

  it('refuses a settings file it cannot parse before anyone signs in, and leaves its bytes where they are', async () => {
    const corrupt = '{"CLAUDE_MEM_CLOUD_SYNC_USER_ID": "user_other",';
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], corrupt);
    expect(exitCode).toBe(1);
    expect(output).toContain('could not be read');
    expect(output).toContain('will not write over a settings file it cannot read');
    expect(readFileSync(settingsPath(), 'utf-8')).toBe(corrupt);
    expect(readdirSync(dataDir).filter(name => name.includes('.corrupt-'))).toEqual([]);
    expect(server.requestsTo('/api/installer/oauth/start')).toHaveLength(0);
  }, 30_000);

  it("prints the server's reason and fails when the join is refused at device approval", async () => {
    server.state.poll = { status: 410, body: { status: 'join_failed', reason: 'team_full', error: 'Acme Eng has no free seats. Ask its owner to add one.' } };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], OWN_OBSERVER);
    expect(exitCode).toBe(1);
    expect(output).toContain('Could not join the team: Acme Eng has no free seats. Ask its owner to add one. (team_full)');
    expect(output).not.toContain('authorization expired');
    expect(readSettingsFile()).toEqual(OWN_OBSERVER);
  }, 30_000);

  it('still reads a 410 without join_failed as an expired sign-in', async () => {
    server.state.poll = { status: 410, body: { status: 'delivered' } };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], OWN_OBSERVER);
    expect(exitCode).toBe(1);
    expect(output).toContain('This browser authorization expired. Run npx claude-mem teambrain join again.');
  }, 30_000);

  it('refuses a TeamBrain address over plain http and saves nothing', async () => {
    server.state.readyBody = { ...seatReadyBody(server.origin), teambrain_url: 'http://teambrain.example.com' };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], OWN_OBSERVER);
    expect(exitCode).toBe(1);
    expect(output).toContain('uses plain http:');
    expect(output).toContain('will not send its sync token there');
    expect(readSettingsFile()).toEqual(OWN_OBSERVER);
  }, 30_000);

  it('says it cannot tell whether the worker restarted when its health check answers badly', async () => {
    server.state.health = { status: 500, body: { error: 'boom' } };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN], OWN_OBSERVER);
    expect(exitCode, output).toBe(0);
    expect(output).toContain('Could not check the claude-mem worker (the worker answered its health check with HTTP 500)');
    expect(output).not.toContain('worker is not running');
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(0);
  }, 30_000);

  it('rejects a bad invite before contacting anyone', async () => {
    const { exitCode, output } = await runCli(['teambrain', 'join', 'https://elsewhere.example/teambrain/app#invite=tb_inviteTokenFixture_0123456789']);
    expect(exitCode).toBe(1);
    expect(output).toContain('This invite is for https://elsewhere.example');
    expect(server.requests).toHaveLength(0);
  }, 30_000);

  it('explains a refused join request', async () => {
    server.state.oauthStart = { status: 410, body: { error: 'invite_expired' } };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN]);
    expect(exitCode).toBe(1);
    expect(output).toContain('The invite may have expired');
    expect(existsSync(settingsPath())).toBe(false);
  }, 30_000);

  it('shows the OAuth server message when the installation credential is rejected', async () => {
    server.state.oauthStart = {
      status: 401,
      body: { error: 'intent_credentials_invalid', message: 'This installation credential was not accepted.' },
    };
    const { exitCode, output } = await runCli(['teambrain', 'join', MOCK_INVITE_TOKEN]);
    expect(exitCode).toBe(1);
    expect(output).toContain('This installation credential was not accepted.');
    expect(existsSync(settingsPath())).toBe(false);
  });
});

describe('npx claude-mem teambrain status, share, backfill, leave, start', () => {
  const joinedSettings = () => ({
    ...JOINED,
    CLAUDE_MEM_TEAMBRAIN_URL: server.origin,
    CLAUDE_MEM_TEAMBRAIN_TEAM_ID: MOCK_TEAM.id,
  });

  it('status replaces only the stale team ID on disk when just one team remains', async () => {
    server.state.teams = [{ ...MOCK_TEAM, role: 'member', broadcasting: false, projects: [] }];
    const initial = { ...joinedSettings(), CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'departed' };
    const { exitCode, output } = await runCli(['teambrain', 'status'], initial);
    expect(exitCode, output).toBe(0);
    expect(output).toContain('(this install)');
    expect(readSettingsFile()).toEqual(joinedSettings());
    expect(saved()).toEqual([]);
  }, 30_000);

  it('leaves a stale selection alone for multiple memberships, a status error or an environment override', async () => {
    const initial = { ...joinedSettings(), CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'departed' };
    server.state.teams.push({ ...server.state.teams[0], id: 'second' });
    await runCli(['teambrain', 'status'], initial);
    expect(readSettingsFile()).toEqual(initial);
    server.state.teams.pop();
    await runCli(['teambrain', 'status'], initial, { CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'explicit' });
    expect(readSettingsFile()).toEqual(initial);
    server.state.status = { status: 503, body: {} };
    await runCli(['teambrain', 'status'], initial);
    expect(readSettingsFile()).toEqual(initial);
  }, 30_000);

  it('status lists the teams with what this install shares and the Cloud Sync state', async () => {
    server.state.syncConfigured = true;
    server.state.teams = [{ ...MOCK_TEAM, role: 'owner', broadcasting: true, projects: ['proj-a'], seats_used: 3, seat_limit: 10 }];
    const { exitCode, output } = await runCli(['teambrain', 'status'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(output).toContain('Acme Eng');
    expect(output).toContain('owner · sharing proj-a · 3 of 10 seats');
    expect(output).toContain('(this install)');
    expect(output).toContain('Cloud sync: current');
    expect(output).toContain('Hooks:');
    expect(server.requestsTo('/api/teambrain/cli/status')).toHaveLength(1);
    expect(server.requestsTo('/api/sync/status')).toHaveLength(1);
  }, 30_000);

  it('status shows the Cloud Sync backlog that delays TeamBrain transfer', async () => {
    server.state.syncConfigured = true;
    server.state.syncStatus = { body: {
      configured: true,
      pending: { observations: 12, summaries: 0, prompts: 3, workState: 1, mutations: 0, tombstones: 0 },
      sync: { state: 'catching-up', message: 'Cloud updates are being synchronized.', upload: { pending: 16, lastSuccessAt: null, error: null } },
    } };
    const { exitCode, output } = await runCli(['teambrain', 'status'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(output).toContain('Cloud updates are being synchronized.');
    expect(output).toContain('16 records waiting to upload');
    expect(output).toContain('TeamBrain sees work after it syncs');
  }, 30_000);

  it('status sums every pending kind from a worker that predates the composed sync state', async () => {
    server.state.syncConfigured = true;
    server.state.syncStatus = { body: {
      configured: true,
      pending: { observations: 2, summaries: 0, prompts: 1, workState: 0, mutations: 0, tombstones: 0, notes: 4 },
      hub: { reachable: true, error: null },
    } };
    const { exitCode, output } = await runCli(['teambrain', 'status'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(output).toContain('7 records waiting to upload');
  }, 30_000);

  it('status relays a paused Cloud Sync state instead of calling it current', async () => {
    server.state.syncConfigured = true;
    server.state.syncStatus = { body: { configured: true, pending: { observations: 0, summaries: 0, prompts: 0, workState: 0, mutations: 0, tombstones: 0 }, sync: { state: 'paused', message: 'Cloud sync is paused after authentication or subscription was refused.', upload: { pending: 0, lastSuccessAt: null, error: null } } } };
    const { exitCode, output } = await runCli(['teambrain', 'status'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(output).toContain('Cloud sync is paused after authentication or subscription was refused.');
    expect(output).not.toContain('Cloud sync: current');
  }, 30_000);

  it('status keeps team status usable when the worker sync status fails', async () => {
    server.state.syncConfigured = true;
    server.state.syncStatus = { status: 500, body: { error: 'boom' } };
    const { exitCode, output } = await runCli(['teambrain', 'status'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(output).toContain('Acme Eng');
    expect(output).toContain('Cloud sync: status unavailable');
  }, 30_000);

  it('status without a team says how to start or join, and asks nobody', async () => {
    const { exitCode, output } = await runCli(['teambrain'], OWN_OBSERVER);
    expect(exitCode).toBe(0);
    expect(output).toContain('not joined on this install');
    expect(output).toContain('npx claude-mem teambrain start');
    expect(output).toContain('Hooks:');
    expect(server.requestsTo('/api/teambrain/cli/status')).toHaveLength(0);
    expect(server.requestsTo('/api/sync/status')).toHaveLength(0);
  }, 30_000);

  it('share --share-all still works without the worker for someone who already shares', async () => {
    server.state.sharing = null;
    server.state.teams = [{ ...MOCK_TEAM, broadcasting: true, projects: ['proj-a'] }];
    const { exitCode, output } = await runCli(['teambrain', 'share', '--share-all'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(server.requestsTo('/api/teambrain/cli/membership')[0].body).toEqual({ team_id: MOCK_TEAM.id, broadcasting: true, projects: null });
  }, 30_000);

  it('share --apps includes the named apps and leaves out the others used in those projects, through the worker', async () => {
    server.state.sharing = { body: SHARING };
    const { exitCode, output } = await runCli(['teambrain', 'share', '--share', 'proj-a', '--apps', 'LINEAR'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(saved()).toEqual([{ teamId: MOCK_TEAM.id, projects: ['proj-a'], apps: { linear: true, slack: false } }]);
    expect(server.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
    expect(output).toContain(`http://localhost:${server.port}/?view=teambrain&team_id=${MOCK_TEAM.id}`);
  }, 30_000);

  it('share without --apps leaves the app choices of someone who already shares as they are', async () => {
    server.state.teams = [{ ...MOCK_TEAM, broadcasting: true, projects: ['proj-a'] }];
    await runCli(['teambrain', 'share', '--share-all'], joinedSettings());
    expect(saved()).toEqual([{ teamId: MOCK_TEAM.id, projects: null }]);
  }, 30_000);

  it('share --apps shares nothing when the app is unknown or the worker cannot keep apps out', async () => {
    server.state.sharing = { body: SHARING };
    const unknown = await runCli(['teambrain', 'share', '--share', 'proj-a', '--apps', 'jira'], joinedSettings());
    expect(unknown.exitCode).toBe(1);
    expect(unknown.output).toContain('No connected app is named jira. Connected apps: Linear, Slack, Notion');
    server.state.sharing = null;
    expect((await runCli(['teambrain', 'share', '--share', 'proj-a', '--apps', 'none'], joinedSettings())).exitCode).toBe(1);
    expect(saved()).toEqual([]);
    expect(server.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
  }, 30_000);

  it('status names the connected apps that are included and left out', async () => {
    server.state.sharing = { body: SHARING };
    const { output } = await runCli(['teambrain', 'status'], joinedSettings());
    expect(output).toContain('Connected apps included: Linear. Left out: Slack.');
  }, 30_000);

  /** `teambrain share` in a real terminal: answers each question once its words show. */
  async function shareInTerminal(settings: Record<string, string>, answers: Array<[question: string, keys: string]>, until: string) {
    dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-teambrain-cli-'));
    homeDir = mkdtempSync(join(tmpdir(), 'claude-mem-teambrain-home-'));
    tempDirs.push(dataDir, homeDir);
    writeFileSync(settingsPath(), JSON.stringify(settings));
    const env: Record<string, string | undefined> = { ...process.env, HOME: homeDir, CLAUDE_MEM_DATA_DIR: dataDir, CMEM_PRO_ORIGIN: server.origin,
      CLAUDE_MEM_WORKER_PORT: String(server.port), CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_TELEMETRY: '0', DO_NOT_TRACK: '1', TERM: 'xterm' };
    for (const key of ['CI', 'CLAUDE_MEM_TEAMBRAIN_URL', 'CLAUDE_MEM_TEAMBRAIN_TEAM_ID', 'CLAUDE_MEM_CLOUD_SYNC_TOKEN', 'CLAUDE_MEM_CLOUD_SYNC_USER_ID']) delete env[key];
    let screen = '';
    const child = Bun.spawn([process.execPath, cliEntry, 'teambrain', 'share'], { cwd: repoRoot, env,
      terminal: { cols: 240, rows: 60, data: (_terminal, bytes) => { screen += new TextDecoder().decode(bytes); } } });
    const plain = () => screen.replace(ANSI_ESCAPE, '');
    for (const [question, keys] of answers) {
      for (let n = 0; n < 200 && !plain().includes(question); n++) await Bun.sleep(50);
      for (const key of keys) { child.terminal!.write(key); await Bun.sleep(80); }
    }
    for (let n = 0; n < 200 && !plain().includes(until); n++) await Bun.sleep(50);
    await Bun.sleep(200);
    child.kill();
    await child.exited;
    return plain();
  }

  it.skipIf(process.platform === 'win32')('asks, for each folder it shares, whether its sessions start with the brief and whether it gets folder context, and saves both', async () => {
    server.state.sharing = { body: SHARING };
    server.state.teams = [{ ...MOCK_TEAM, broadcasting: true, projects: ['proj-a'] }];
    const screen = await shareInTerminal(joinedSettings(), [
      ['Share which projects', '\r'],
      ['with the Acme Eng brief?', ' \r'],
      ['Add context to these folders automatically?', ' \r'],
      ['connected apps were used', '\r'],
    ], 'CLAUDE.md files of recent work in proj-a');
    expect(screen).toContain('Sessions in these folders start without the Acme Eng brief.');
    expect(screen).toContain('claude-mem keeps CLAUDE.md files of recent work in proj-a.');
    expect(saved()).toEqual([{ teamId: MOCK_TEAM.id, projects: ['proj-a'], apps: { linear: true, slack: false } }]);
    const settings = readSettingsFile();
    expect(JSON.parse(settings.CLAUDE_MEM_FOLDER_MD_PROJECTS)).toEqual(['proj-a']);
    expect(JSON.parse(settings.CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE)).toEqual(['proj-a']);
    expect(settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe(MOCK_TEAM.id);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('shares nothing and saves no context when the context question is cancelled', async () => {
    server.state.sharing = { body: SHARING };
    server.state.teams = [{ ...MOCK_TEAM, broadcasting: true, projects: ['proj-a'] }];
    const screen = await shareInTerminal(joinedSettings(), [
      ['Share which projects', '\r'],
      ['with the Acme Eng brief?', '\x03'],
    ], 'Nothing changed.');
    expect(screen).toContain('Nothing changed.');
    expect(saved()).toEqual([]);
    expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE).toBeUndefined();
  }, 60_000);

  it.skipIf(process.platform === 'win32')('says CLAUDE.md files stay on everywhere while the global switch is on', async () => {
    server.state.sharing = { body: SHARING };
    server.state.teams = [{ ...MOCK_TEAM, broadcasting: true, projects: ['proj-a'] }];
    const screen = await shareInTerminal({ ...joinedSettings(), CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'true' }, [
      ['Share which projects', '\r'],
      ['with the Acme Eng brief?', '\r'],
      ['connected apps were used', '\r'],
    ], 'claude-mem keeps CLAUDE.md files of recent work in every folder.');
    expect(screen).toContain('claude-mem keeps CLAUDE.md files of recent work in every folder.');
    expect(screen).not.toContain('claude-mem adds no CLAUDE.md files');
    expect(JSON.parse(readSettingsFile().CLAUDE_MEM_FOLDER_MD_PROJECTS)).toEqual([]);
  }, 60_000);

  it('status names the folders whose context differs from the defaults', async () => {
    const { output } = await runCli(['teambrain', 'status'], {
      ...joinedSettings(), CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: '["proj-b"]', CLAUDE_MEM_FOLDER_MD_PROJECTS: '["proj-a"]',
    });
    expect(output).toContain('Context: sessions in proj-b start without the team brief; CLAUDE.md files of recent work in proj-a.');
  }, 30_000);

  it('share without a terminal needs a flag', async () => {
    const { exitCode, output } = await runCli(['teambrain', 'share'], joinedSettings());
    expect(exitCode).toBe(1);
    expect(output).toContain('--share <a,b>');
    expect(server.requestsTo('/api/teambrain/cli/membership')).toHaveLength(0);
  }, 30_000);

  it('never downgrades a backfill on a host without an active member rule', async () => {
    for (const saved of [undefined, null, { ...guardrails, rule: { projects: [], repositories: [] } }]) {
      server.state.teams = [{ ...MOCK_TEAM, role: 'member', broadcasting: true, projects: ['proj-a'], guardrails: saved }];
      const { exitCode, output } = await runCli(['teambrain', 'backfill', '--days', '90'], joinedSettings());
      expect(exitCode, output).toBe(1);
      expect(output).toContain('No backfill was sent');
    }
    expect(server.requests.filter(r => r.path.endsWith('/backfill'))).toHaveLength(0);
  }, 45_000);

  it('backfill --days copies recent shared observations for the install team', async () => {
    server.state.teams = [{ ...MOCK_TEAM, guardrails, role: 'member', broadcasting: true, projects: ['proj-a'], seats_used: 2, seat_limit: 5 }];
    server.state.backfill = { body: { ok: true, team_id: MOCK_TEAM.id, applied_revision: 3, run_id: 7, copied: 2, truncated: false, since: '2026-11-01T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z' } };
    const { exitCode, output } = await runCli(['teambrain', 'backfill', '--days', '30'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(server.requestsTo('/api/teambrain/cli/guardrails/backfill')[0].body).toEqual({ team_id: MOCK_TEAM.id, days: 30, expected_revision: 3 });
    expect(output).toContain('Copied 2 observations from the last 30 days');
  }, 30_000);

  it('backfill requires a whole number of days from 1 to 90 before contacting TeamBrain', async () => {
    for (const args of [[], ['--days', '0'], ['--days', '91'], ['--days', 'x']]) {
      const { exitCode, output } = await runCli(['teambrain', 'backfill', ...args], joinedSettings());
      expect(exitCode).toBe(1);
      expect(output).toContain('--days');
    }
    expect(server.requests).toHaveLength(0);
  }, 30_000);

  it('backfill refuses when the team is not sharing and relays the server not_sharing answer', async () => {
    const notSharing = await runCli(['teambrain', 'backfill', '--days', '7'], joinedSettings());
    expect(notSharing.exitCode).toBe(1);
    expect(notSharing.output).toContain('is not sharing projects');
    expect(server.requestsTo('/api/teambrain/cli/guardrails/backfill')).toHaveLength(0);

    server.state.teams = [{ ...MOCK_TEAM, guardrails, role: 'member', broadcasting: true, projects: ['proj-a'], seats_used: 2, seat_limit: 5 }];
    server.state.backfill = { status: 409, body: { error: 'Turn on sharing for this team before backfilling recent work.', code: 'not_sharing' } };
    const refused = await runCli(['teambrain', 'backfill', '--days', '7'], joinedSettings());
    expect(refused.exitCode).toBe(1);
    expect(refused.output).toContain('turn on sharing for this team before backfilling recent work');
  }, 30_000);

  it('backfill waits past the 15 s limit of other TeamBrain calls, up to the server\'s 120 s', async () => {
    expect(TEAMBRAIN_BACKFILL_TIMEOUT_MS).toBe(120_000);
    server.state.teams = [{ ...MOCK_TEAM, guardrails, role: 'member', broadcasting: true, projects: ['proj-a'], seats_used: 2, seat_limit: 5 }];
    server.state.backfill = {
      delayMs: 15_500,
      body: { ok: true, team_id: MOCK_TEAM.id, applied_revision: 3, run_id: 8, copied: 500, truncated: false, since: '2026-11-01T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z' },
    };
    const { exitCode, output } = await runCli(['teambrain', 'backfill', '--days', '30'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(output).toContain('Copied 500 observations from the last 30 days');
  }, 45_000);

  it('backfill timeout says the copy may still finish and that re-running is safe', async () => {
    server.state.backfill = { delayMs: 1_000 };
    const connection = { teambrainUrl: server.origin, syncToken: MOCK_SEAT_SETUP_TOKEN, syncUserId: MOCK_SEAT_USER_ID, teamId: MOCK_TEAM.id };
    const result = await backfillTeamBrain(connection, { guardrails, teamId: MOCK_TEAM.id, days: 30 }, 150);
    if (result.ok) throw new Error('expected a timeout');
    expect(result.kind).toBe('timeout');
    const message = backfillFailureMessage('Acme', result);
    expect(message).toContain('did not answer within');
    expect(message).toContain('may still be finishing on the server');
    expect(message).toContain('Running the same command again is safe');
    expect(backfillFailureMessage('Acme', { ok: false, kind: 'http_error', reason: 'boom', status: 500 })).toBe('Could not backfill Acme: boom');
  });

  describe('backfill after app choices', () => {
    const DAY = 24 * 60 * 60_000;
    const choice = (change: Record<string, unknown>) => ({ 'teambrain-apps.json': JSON.stringify({
      version: 1, teams: [MOCK_TEAM.id], projects: ['proj-a'], checkedAt: 1, asks: {},
      apps: { slack: { label: 'Slack', included: false } }, ...change }) });
    const backfill = (days: string, files: Record<string, string>) =>
      runCli(['teambrain', 'backfill', '--days', days], joinedSettings(), {}, files);
    const sentDays = () => server.requestsTo('/api/teambrain/cli/guardrails/backfill').map(request => (request.body as { days: number }).days);

    beforeEach(() => {
      server.state.teams = [{ ...MOCK_TEAM, guardrails, role: 'member', broadcasting: true, projects: ['proj-a'], seats_used: 2, seat_limit: 5 }];
      server.state.backfill = { body: { ok: true, team_id: MOCK_TEAM.id, applied_revision: 3, run_id: 7, copied: 2, truncated: false, since: '2026-11-01T00:00:00.000Z', until: '2026-12-01T00:00:00.000Z' } };
    });

    it('copies only whole days since left-out apps were held back', async () => {
      const { exitCode, output } = await backfill('30', choice({ heldSince: Date.now() - 5.5 * DAY }));
      expect(exitCode, output).toBe(0);
      expect(sentDays()).toEqual([5]);
      expect(output).toContain('Copying 5 days instead of 30');
      expect(output).toContain('from the last 5 days');
    }, 30_000);

    it('copies the days asked for when the choices are older than that', async () => {
      const { output } = await backfill('3', choice({ heldSince: Date.now() - 5.5 * DAY }));
      expect(sentDays()).toEqual([3]);
      expect(output).not.toContain('instead of');
    }, 30_000);

    it('copies nothing when the cutoff is under a day old, and says when to try again', async () => {
      const { exitCode, output } = await backfill('30', choice({ heldSince: Date.now() - 0.5 * DAY }));
      expect(exitCode, output).toBe(1);
      expect(output).toContain('Nothing can be copied yet');
      expect(output).toContain('try again a day after the last change');
      expect(sentDays()).toEqual([]);
    }, 30_000);

    it('copies full days on Day 1 when zero apps were excluded', async () => {
      const zeroExcluded = { 'teambrain-apps.json': JSON.stringify({
        version: 1, teams: [MOCK_TEAM.id], projects: ['proj-a'], checkedAt: Date.now(), asks: {},
        apps: { linear: { label: 'Linear', included: true } },
      }) };
      const { exitCode, output } = await backfill('30', zeroExcluded);
      expect(exitCode, output).toBe(0);
      expect(sentDays()).toEqual([30]);
    }, 30_000);

    it('asks for a save when waiting alone would never help: the cutoff is unknown, unreadable, or misses a folder cmem.ai shares', async () => {
      for (const files of [
        choice({}),
        { 'teambrain-apps.json': '{broken' },
        choice({ heldSince: Date.now() - 50 * DAY, projects: ['other'] }),
      ]) {
        const { exitCode, output } = await backfill('30', files);
        expect(exitCode, output).toBe(1);
        expect(output).toContain('Nothing can be copied yet');
        expect(output).toContain('npx claude-mem teambrain share');
        expect(output).not.toContain('a day after the last change');
      }
      expect(sentDays()).toEqual([]);
    }, 60_000);
  });

  it('backfill relays a rate-limited answer plainly', async () => {
    server.state.teams = [{ ...MOCK_TEAM, guardrails, role: 'member', broadcasting: true, projects: ['proj-a'], seats_used: 2, seat_limit: 5 }];
    server.state.backfill = { status: 429, body: { error: 'Too many backfills.', code: 'rate_limited' } };
    const { exitCode, output } = await runCli(['teambrain', 'backfill', '--days', '7'], joinedSettings());
    expect(exitCode).toBe(1);
    expect(output).toContain('a backfill for this team ran in the last 30 seconds; try again shortly');
  }, 30_000);

  it('leave posts the team and switches TeamBrain off when no team is left', async () => {
    const { exitCode, output } = await runCli(['teambrain', 'leave'], joinedSettings(), {}, { 'teambrain-apps.json': '{}' });
    expect(exitCode, output).toBe(0);
    expect(server.requestsTo('/api/teambrain/cli/leave')[0].body).toEqual({ team_id: MOCK_TEAM.id });
    const settings = readSettingsFile();
    expect(settings.CLAUDE_MEM_TEAMBRAIN_URL).toBe('');
    expect(settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe('');
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe(MOCK_SEAT_SETUP_TOKEN);
    expect(output).toContain('Left Acme Eng');
    expect(existsSync(join(dataDir, 'teambrain-apps.json'))).toBe(false);
  }, 30_000);

  it('leave turns sync off too for a seat-only account in no team now, and restarts the worker without it', async () => {
    server.state.syncConfiguredAfterRestart = false;
    const { exitCode, output } = await runCli(['teambrain', 'leave'], { ...joinedSettings(), CLAUDE_MEM_PRO_PLAN: 'teambrain_seat' });
    expect(exitCode, output).toBe(0);
    const settings = readSettingsFile();
    for (const key of ['CLAUDE_MEM_TEAMBRAIN_URL', 'CLAUDE_MEM_TEAMBRAIN_TEAM_ID', 'CLAUDE_MEM_CLOUD_SYNC_TOKEN', 'CLAUDE_MEM_CLOUD_SYNC_USER_ID', 'CLAUDE_MEM_CLOUD_SYNC_HUB_URL', 'CLAUDE_MEM_PRO_PLAN']) {
      expect(settings[key]).toBe('');
    }
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID).toBe(MOCK_SEAT_USER_ID);
    expect(settings.CLAUDE_MEM_PROVIDER).toBe('gemini');
    expect(output).toContain('Cloud sync is off for this install too');
    expect(output).toContain('Your memory stays on this machine');
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(1);
    expect(output).toContain('The worker restarted without cloud sync.');
  }, 30_000);

  it('leave keeps sync for a Pro account in no team now', async () => {
    const { exitCode, output } = await runCli(['teambrain', 'leave'], { ...joinedSettings(), CLAUDE_MEM_PRO_PLAN: 'pro' });
    expect(exitCode, output).toBe(0);
    const settings = readSettingsFile();
    expect(settings.CLAUDE_MEM_TEAMBRAIN_URL).toBe('');
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe(MOCK_SEAT_SETUP_TOKEN);
    expect(output).toContain('Cloud sync settings were not changed.');
    expect(server.requestsTo('/api/admin/restart')).toHaveLength(0);
  }, 30_000);

  it('leave points the install at a team it is still in', async () => {
    server.state.teams = [
      { ...MOCK_TEAM, role: 'member', broadcasting: true, projects: null, seats_used: 2, seat_limit: 5 },
      { id: 'team_2', name: 'Platform', role: 'member', broadcasting: false, projects: null, seats_used: 1, seat_limit: 3 },
    ];
    const { exitCode, output } = await runCli(['teambrain', 'leave'], { ...joinedSettings(), CLAUDE_MEM_PRO_PLAN: 'teambrain_seat' });
    expect(exitCode, output).toBe(0);
    const settings = readSettingsFile();
    expect(settings.CLAUDE_MEM_TEAMBRAIN_URL).toBe(server.origin);
    expect(settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe('team_2');
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe(MOCK_SEAT_SETUP_TOKEN);
    expect(output).toContain('This install now uses Platform.');
  }, 30_000);

  it('leave says what it cleared when the team list cannot be read, clearing both TeamBrain keys and no sync key', async () => {
    server.state.status = { status: 500, body: { error: 'database down' } };
    const { exitCode, output } = await runCli(['teambrain', 'leave'], { ...joinedSettings(), CLAUDE_MEM_PRO_PLAN: 'teambrain_seat' });
    expect(exitCode, output).toBe(0);
    expect(server.requestsTo('/api/teambrain/cli/leave')[0].body).toEqual({ team_id: MOCK_TEAM.id });
    expect(output).toContain('Could not read your teams before leaving:');
    expect(output).toContain('Could not read which teams this account is still in:');
    expect(output).toContain('Cleared CLAUDE_MEM_TEAMBRAIN_URL and CLAUDE_MEM_TEAMBRAIN_TEAM_ID on this install. Cloud sync settings were not changed.');
    const settings = readSettingsFile();
    expect(settings.CLAUDE_MEM_TEAMBRAIN_URL).toBe('');
    expect(settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID).toBe('');
    expect(settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN).toBe(MOCK_SEAT_SETUP_TOKEN);
  }, 30_000);

  it('leave tidies an install whose team is already gone on the server, without asking it to leave', async () => {
    server.state.teams = [];
    const { exitCode, output } = await runCli(['teambrain', 'leave'], joinedSettings());
    expect(exitCode, output).toBe(0);
    expect(server.requestsTo('/api/teambrain/cli/leave')).toHaveLength(0);
    expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_URL).toBe('');
    expect(output).toContain(`no longer in team ${MOCK_TEAM.id}; removing it from this install`);
  }, 30_000);

  it('leave refuses a named team this account is not in, and changes nothing', async () => {
    const { exitCode, output } = await runCli(['teambrain', 'leave', 'team_typo'], joinedSettings());
    expect(exitCode).toBe(1);
    expect(output).toContain('This account is not in team team_typo');
    expect(server.requestsTo('/api/teambrain/cli/leave')).toHaveLength(0);
    expect(readSettingsFile().CLAUDE_MEM_TEAMBRAIN_URL).toBe(server.origin);
  }, 30_000);

  it('start prints the team page when there is no browser to open', async () => {
    const { exitCode, output } = await runCli(['teambrain', 'start']);
    expect(exitCode).toBe(0);
    expect(output).toContain(`${server.origin}/teambrain/start`);
    expect(output).toContain('Open that link in a browser');
  }, 30_000);

  it('rejects an unknown subcommand and an unknown flag with the usage', async () => {
    const unknown = await runCli(['teambrain', 'frobnicate']);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.output).toContain('Usage: npx claude-mem teambrain <command>');
    const badFlag = await runCli(['teambrain', 'share', '--bogus']);
    expect(badFlag.exitCode).toBe(1);
    expect(badFlag.output).toContain('Usage: npx claude-mem teambrain <command>');
  }, 30_000);
});
