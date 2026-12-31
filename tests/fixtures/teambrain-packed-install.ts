/**
 * `npx claude-mem install --teambrain '<invite-link>'` on a clean computer: the
 * packed npm package, an empty home folder, the real runtime install and the
 * real worker. Only cmem.ai and the sync hub are stand-ins.
 *
 * Usage: bun tests/fixtures/teambrain-packed-install.ts <folder the tarball was installed in>
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MOCK_INVITE_TOKEN, MOCK_SEAT_SETUP_TOKEN, MOCK_SEAT_USER_ID, MOCK_TEAM, startTeamBrainMock } from '../helpers/teambrain-mock-server.js';

const installDir = resolve(process.argv[2] ?? '');
const packageDir = join(installDir, 'node_modules', 'claude-mem');
const packed = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as { version: string };

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(done => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address() as { port: number };
  await new Promise(done => probe.close(done));
  return port;
}

const hubBearers: Array<string | null> = [];
const hub = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(request) {
    if (new URL(request.url).pathname !== '/v1/sync/status') return Response.json({ error: 'not_found' }, { status: 404 });
    hubBearers.push(request.headers.get('authorization'));
    return Response.json({ protocol_version: 2, epoch: '1', head_seq: '0', projected_seq: '0' });
  },
});

const cmem = await startTeamBrainMock();
cmem.state.readyBody.hub_url = `http://127.0.0.1:${hub.port}`;
const home = mkdtempSync(join(tmpdir(), 'claude-mem-clean-teambrain-'));
const workerPort = await freePort();
const env: Record<string, string | undefined> = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  CMEM_PRO_ORIGIN: cmem.origin,
  CLAUDE_MEM_WORKER_PORT: String(workerPort),
  CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
  CLAUDE_MEM_TELEMETRY: '0',
  CLAUDE_MEM_SKIP_SHELL_RC: '1',
  DO_NOT_TRACK: '1',
  NO_COLOR: '1',
};
for (const key of Object.keys(env)) {
  if (/^CLAUDE_MEM_(CLOUD_SYNC|TEAMBRAIN|DATA_DIR|PRO_)/.test(key) || key === 'CLAUDE_CONFIG_DIR') delete env[key];
}

async function cli(...args: string[]): Promise<{ exitCode: number; output: string }> {
  const child = Bun.spawn(['npx', '--no', 'claude-mem', ...args], { cwd: installDir, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { exitCode: await child.exited, output: stdout + stderr };
}

const readJson = (...path: string[]) => JSON.parse(readFileSync(join(home, ...path), 'utf8'));

try {
  const invite = `${cmem.origin}/teambrain/app#invite=${MOCK_INVITE_TOKEN}`;
  const first = await cli('install', '--teambrain', invite);
  console.log(first.output);
  check(first.exitCode === 0, `install --teambrain exited ${first.exitCode}`);
  check(first.output.includes(`TeamBrain setup complete for ${MOCK_TEAM.name}`), 'the install did not report completion');
  check(!first.output.includes(MOCK_INVITE_TOKEN) && !first.output.includes(MOCK_SEAT_SETUP_TOKEN), 'the install printed a credential');

  const settings = readJson('.claude-mem', 'settings.json');
  check(settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID === MOCK_SEAT_USER_ID, 'the seat\'s Cloud Sync account was not saved');
  check(settings.CLAUDE_MEM_TEAMBRAIN_TEAM_ID === MOCK_TEAM.id, 'the team was not saved');
  const registered = readJson('.claude', 'plugins', 'installed_plugins.json').plugins?.['claude-mem@thedotmack'];
  check(registered?.[0]?.version === packed.version, 'the plugin was not registered in Claude Code');

  check(hubBearers.includes(`Bearer ${MOCK_SEAT_SETUP_TOKEN}`), 'the installed worker never reached the hub as the seat');
  const starts = cmem.requestsTo('/api/installer/oauth/start');
  check(starts.length === 1, `expected one device approval, saw ${starts.length}`);
  const memberships = cmem.requestsTo('/api/teambrain/cli/membership').map(request => request.body as { broadcasting?: boolean; projects?: unknown });
  check(memberships.length === 1 && memberships[0].broadcasting === true
    && Array.isArray(memberships[0].projects) && memberships[0].projects.length > 0,
  `expected one save of the team folders, saw ${JSON.stringify(memberships)}`);
  // Never "all projects": only the team's own folder keys.
  check((memberships[0].projects as string[]).every(key => key.startsWith('tb-')), 'an ordinary project was shared');
  check(cmem.requestsTo('/api/teambrain/cli/backfill').length === 0, 'the install copied old work to the team');

  // Running it again for the accepted seat needs neither the link nor a second approval.
  Object.assign(cmem.state.teams[0], { broadcasting: true, projects: memberships[0].projects });
  const second = await cli('install', '--teambrain');
  console.log(second.output);
  check(second.exitCode === 0, `the second install --teambrain exited ${second.exitCode}`);
  check(cmem.requestsTo('/api/installer/oauth/start').length === 1, 'the second run asked for another approval');
  console.log('PASS: one command took a clean computer to a working TeamBrain seat.');
} finally {
  await cli('stop').catch(() => null);
  hub.stop(true);
  await cmem.stop();
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
