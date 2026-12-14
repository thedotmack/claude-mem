// Exercise the npm bin as an installed program. This file doubles as a Node
// preload so the real CLI can never start a worker, open a browser or dial out.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const { join, resolve } = require('node:path');
const { syncBuiltinESMExports } = require('node:module');

const owner = '1276de41-e91e-42ee-bfeb-d55224663657';
const other = 'b2bf6804-1c86-45ae-836a-cd9b7d40cd5a';
const token = 'offline-sync-test-only';
const pairing = 'a'.repeat(32);
const secret = 'b'.repeat(48);
const origin = 'https://cmem.ai';
const claim = '/api/pro/trial/claim?pairing=' + pairing;
const hub = 'https://sync.cmem.ai';
const remote = 'https://worker.example.invalid';
const settings = (home) => join(home, '.claude-mem', 'settings.json');
const accountPath = (home, scenario) =>
  scenario.startsWith('split-') ? join(home, 'separate', 'settings.json') : settings(home);

function fixture() {
  const { HOME, SCENARIO } = process.env;
  const note = (event) => fs.appendFileSync(join(HOME, 'events'), event + '\n');
  // The CLI intentionally catches failures. A rejected test assertion must
  // still fail the parent, even for an expected CLI error or a best-effort call.
  const fail = (message) => {
    console.error('Unexpected operation', message);
    process.exit(71);
  };
  os.hostname = () => 'test-computer';
  process.kill = () => fail('signal');
  require('node:net').Socket.prototype.connect = () => fail('socket');
  cp.spawnSync = (cmd, args) => {
    if (!['open', 'xdg-open'].includes(cmd) || args.length !== 1 || args[0] !== origin + claim) fail('opener');
    note('open');
    return { status: 0 };
  };
  syncBuiltinESMExports();

  let restarted = false;
  let polls = 0;
  global.fetch = async (url, init = {}) => {
    try {
      const method = init.method ?? 'GET';
      const body = init.body && JSON.parse(init.body);
      const u = new URL(url);
      const route = method + ' ' + u.pathname;
      if (u.search || u.hash) fail('request parameters');
      if (u.origin === origin) {
        assert.equal(new Headers(init.headers).get('X-Claude-Mem-Token'), null);
        if (route === 'POST /api/installer/oauth/start') {
          assert.equal(body.source, 'npx-installer');
          assert.equal(body.cloud_sync_offer, undefined);
          note('start');
          return Response.json({
            pairing_id: pairing, secret, user_code: 'ABCD-2345',
            authorization_url: origin + '/login?next=' + encodeURIComponent(claim + '&login_only=1'),
            checkout_url: origin + claim + '&trial=30', expires_in: 20, poll_interval: 1,
          });
        }
        if (route === 'POST /api/pro/trial/poll') {
          assert.deepEqual(body, { pairing_id: pairing, secret });
          note('poll');
          if (SCENARIO === 'expired') return Response.json({ status: 'expired' }, { status: 410 });
          if (SCENARIO === 'approved' && polls++ === 0) {
            return Response.json({ stage: 'awaiting_approval' }, { status: 202 });
          }
          if (SCENARIO === 'split-change') {
            const bootstrap = JSON.parse(fs.readFileSync(settings(HOME)));
            fs.writeFileSync(settings(HOME), JSON.stringify({ ...bootstrap, CLAUDE_MEM_WORKER_URL: remote }));
          }
          const credentials = SCENARIO === 'bundled'
            ? { plan: 'pro', memory_key: token, memory_model: 'cmem-observer', memory_base_url: origin }
            : { plan: SCENARIO === 'denied' ? undefined : 'cloud_sync' };
          return Response.json({
            status: 'ready', user_id: SCENARIO === 'wrong' ? other : owner,
            setup_token: token, hub_url: hub, ...credentials,
          });
        }
        fail(route);
      }
      assert.equal(u.origin, 'http://127.0.0.1:48192');
      if (route === 'GET /api/health') return Response.json({ pid: restarted ? 222 : 111 });
      if (route === 'GET /api/ready') {
        note('ready');
        return new Response('event: phase\ndata: {"phase":"ready"}\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      assert.equal(new Headers(init.headers).get('X-Claude-Mem-Token'), 'local-test-only');
      if (route === 'POST /api/sync/setup/verify') {
        assert.deepEqual(body, { expectedAccount: owner });
        note('verify');
        if (SCENARIO === 'mismatch' || (SCENARIO === 'switched' && restarted)) return Response.json({}, { status: 409 });
        if (SCENARIO === 'older') return Response.json({}, { status: 404 });
        const configured = restarted || SCENARIO === 'retry';
        return Response.json({ configured, hub: { reachable: configured } });
      }
      if (route === 'GET /api/setup/state') {
        note('idle');
        return Response.json({ backgroundWorkRunning: [] });
      }
      if (route === 'POST /api/admin/restart') {
        assert.equal(JSON.parse(fs.readFileSync(accountPath(HOME, SCENARIO))).CLAUDE_MEM_CLOUD_SYNC_TOKEN, token);
        note('restart');
        restarted = true;
        return Response.json({ ok: true });
      }
      if (route === 'GET /api/sync/status' && restarted) {
        note('status');
        return Response.json({ configured: true, hub: { reachable: true } });
      }
      fail(route);
    } catch (error) {
      fail(error.message);
    }
  };
}

function main() {
  assert.equal(process.platform, 'darwin', 'Run this lane on macOS with sandbox-exec.');
  const archive = resolve(process.argv[2]);
  const root = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'cmem-connect-')));
  try {
    // Unpack only the self-contained distributed executable and its manifest.
    const pkg = join(root, 'node_modules', 'claude-mem');
    const entry = join(pkg, 'dist/npx-cli/index.js');
    fs.mkdirSync(join(pkg, 'dist/npx-cli'), { recursive: true });
    for (const name of ['package.json', 'dist/npx-cli/index.js']) {
      const bytes = cp.execFileSync('tar', ['-xOf', archive, 'package/' + name], { maxBuffer: 64 * 1024 ** 2 });
      fs.writeFileSync(join(pkg, name), bytes);
    }
    const { name, bin, version } = JSON.parse(fs.readFileSync(join(pkg, 'package.json')));
    assert.equal(name, 'claude-mem');
    assert.equal(resolve(pkg, bin[name]), entry);
    const preload = join(root, 'transport.cjs');
    fs.copyFileSync(__filename, preload);
    const original = {
      CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
      CLAUDE_MEM_WORKER_PORT: '48192',
      CLAUDE_MEM_LOCAL_API_TOKEN: 'local-test-only',
      CLAUDE_MEM_PROVIDER: 'claude',
      CLAUDE_MEM_MODEL: 'test-model',
      CLAUDE_MEM_TELEMETRY_ENABLED: 'false',
    };
    const approved = {
      ...original,
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: token,
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: owner,
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: hub,
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'test-computer',
      CLAUDE_MEM_PRO_PLAN: 'cloud_sync',
    };

    function run(scenario, expected, message) {
      const home = join(root, scenario === 'retry' ? 'approved' : scenario);
      fs.mkdirSync(join(home, '.claude-mem'), { recursive: true });
      const path = accountPath(home, scenario);
      if (scenario.startsWith('split-')) {
        const data = join(home, 'separate');
        fs.mkdirSync(data);
        fs.writeFileSync(settings(home), JSON.stringify({
          ...original, CLAUDE_MEM_DATA_DIR: data,
          ...(scenario === 'split-remote' && { CLAUDE_MEM_WORKER_URL: remote }),
          ...(scenario === 'split-host' && { CLAUDE_MEM_WORKER_HOST: 'worker.example.invalid' }),
          ...(scenario === 'split-override' && { CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:48192' }),
        }));
      }
      if (scenario !== 'retry') fs.writeFileSync(path, JSON.stringify(original));
      const before = fs.readFileSync(path);
      const trace = join(home, 'events');
      fs.writeFileSync(trace, '');
      const args = [
        '--require', preload, entry, 'sync', 'connect', '--account', owner,
      ];
      const profile = '(version 1)(allow default)(deny network*)(deny process-fork)(deny file-write*)' +
        '(allow file-write* (subpath (param "TEST_HOME")) (literal "/dev/null"))';
      const result = cp.spawnSync('/usr/bin/sandbox-exec',
        ['-D', 'TEST_HOME=' + home, '-p', profile, process.execPath, ...args], {
          cwd: home, timeout: 15000, encoding: 'utf8',
          env: { HOME: home, TMPDIR: home, PATH: home, SCENARIO: scenario, DO_NOT_TRACK: '1' },
        });
      const output = result.stdout + result.stderr;
      for (const value of [secret, token, owner, other, original.CLAUDE_MEM_LOCAL_API_TOKEN, 'worker.example.invalid']) {
        assert(!output.includes(value), 'A credential or account ID appeared in the terminal');
      }
      assert.equal(result.status, message ? 1 : 0, scenario + ' ' + output.slice(-850));
      assert.match(output, message || /connected/i);
      if (!message) {
        assert(output.includes('http://127.0.0.1:48192/viewer'));
        assert(output.includes('usual authenticated viewer link'));
      } else assert(!/\/viewer|Cloud sync is on|Cloud Sync is connected/i.test(output));
      assert.deepEqual(fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean), expected);
      if (expected.includes('restart')) {
        assert.equal(fs.statSync(path).mode & 0o777, 0o600);
        assert.deepEqual(JSON.parse(fs.readFileSync(path)), {
          ...approved, CLAUDE_MEM_PRO_PLAN: scenario === 'bundled' ? 'pro' : 'cloud_sync',
        });
      } else assert.deepEqual(fs.readFileSync(path), before);
      for (const dir of ['.claude', '.codex', '.cursor']) assert(!fs.existsSync(join(home, dir)));
      console.log('PASS', name + '@' + version, 'sync connect', scenario);
    }

    const check = ['ready', 'verify'];
    const approval = [...check, 'start', 'open', 'poll'];
    const restart = ['idle', 'restart', 'status', 'verify'];
    run('approved', [...approval, 'poll', ...restart]);
    run('retry', check);
    run('bundled', [...approval, ...restart]);
    run('switched', [...approval, ...restart], /different account/);
    run('expired', approval, /expired/);
    run('denied', approval, /active Cloud Sync access/);
    run('wrong', approval, /approved account differs/);
    run('mismatch', check, /different account/);
    run('older', check, /@latest update/);
    run('split-local', [...approval, ...restart]);
    run('split-remote', [], /local Claude-Mem worker/);
    run('split-host', [], /local Claude-Mem worker/);
    run('split-override', [], /local Claude-Mem worker/);
    run('split-change', approval, /local Claude-Mem worker/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) main();
else fixture();
