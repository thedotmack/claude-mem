// Run with Bun and a local npm pack --ignore-scripts archive after npm run build.
// Use the checkout's test fixtures. Launch both shipped entry points with Node.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from 'bun:sqlite';
import { pathOf, schema, writer } from '../fixture.mjs';
import { removeTempDir } from '../../helpers/temp-dir.ts';

const archive = resolve(process.argv[2]);
const node = Bun.which('node');
assert.ok(node, 'Node is required to launch the packed command');
const root = mkdtempSync(join(tmpdir(), 'cm pack '));
try {
  execFileSync('tar', ['-xzf', basename(archive), '-C', root], { cwd: dirname(archive), timeout: 60000 });
  const pkg = join(root, 'package');
  const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
  const cli = join(pkg, manifest.bin['claude-mem']);
  const skill = join(pkg, 'plugin', 'skills', '2026', 'scripts', 'open.cjs');
  const home = join(root, 'User 測試');
  const data = join(home, 'Memory #1');
  const output = join(data, 'year-in-review');
  const report = join(output, 'Claude-Mem-2026.html');
  const project = join(root, 'project');
  mkdirSync(project);

  function run(entry, args, status = 0) {
    const result = spawnSync(node, [entry, ...args], {
      cwd: project, encoding: 'utf8', timeout: 45000, windowsHide: true,
      env: {
        HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot,
        TEMP: root, TMP: root, TMPDIR: root, BUN_TMPDIR: root, BUN: process.execPath,
        CLAUDE_MEM_DATA_DIR: data, CI: '1', DO_NOT_TRACK: '1', CLAUDE_MEM_TELEMETRY: '0',
        CLAUDE_MEM_ANNOUNCEMENTS: '0', ...(entry === skill ? { CMEM_REVIEW_NO_OPEN: '1' } : {}),
      },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, status, [entry, ...args, result.stderr, result.stdout].join(' '));
    return status ? result.stderr : result.stdout;
  }

  function checkReport(stdout, total) {
    assert.match(stdout, total ? /recap is ready/ : /No memories are available/);
    const link = stdout.match(/\[Claude-Mem 2026: Year in Review\]\(<(file:[^>]+)>\)/);
    assert.ok(link, stdout);
    assert.equal(fileURLToPath(link[1]), report);
    // --no-open must reach the renderer. Even under CI, a normal completion records a stop.
    assert.deepEqual(readdirSync(output), [basename(report)]);
    const html = readFileSync(report, 'utf8');
    assert.ok(html.includes("connect-src 'none'"));
    assert.ok(!html.includes('<meta name="local-actions"'));
    const encoded = html.match(/<script id="data"[^>]*>([^<]+)<\/script>/)[1];
    const model = JSON.parse(Buffer.from(encoded, 'base64').toString());
    assert.equal(model.views.standard.total, total);
    assert.equal(model.post, '');
    assert.doesNotMatch(JSON.stringify(model), /DO-NOT-EXPORT|Example note/);
  }

  const db = schema(data);
  const args = ['2026', '--no-open'];
  try {
    db.exec('ALTER TABLE observations RENAME COLUMN metadata TO legacy');
    for (const [entry, flags] of [[cli, args], [skill, []]]) {
      assert.match(run(entry, flags, 1), /lacks the fields needed to verify local records/);
      assert.ok(!existsSync(report));
    }
    db.exec('ALTER TABLE observations RENAME COLUMN legacy TO metadata');
    checkReport(run(cli, args), 0);
    rmSync(report);
    checkReport(run(skill, []), 0);

    // Simulate an active worker with uncheckpointed writes. The synced row must be excluded.
    db.exec('PRAGMA journal_mode=WAL');
    const add = writer(db);
    add({ cwd: 'C:\\Projects\\Example' });
    add({ origin: 'other' });
    const wal = pathOf(data) + '-wal';
    const before = readFileSync(wal);
    assert.ok(before.length);
    checkReport(run(cli, args), 1);
    assert.ok(readFileSync(wal).equals(before));
  } finally {
    db.close();
  }

  const before = readFileSync(pathOf(data));
  rmSync(report);
  checkReport(run(skill, []), 1);
  rmSync(report);
  assert.match(run(cli, ['2026', '--dismiss']), /announcements dismissed/);
  assert.match(run(skill, ['--dismiss']), /announcements dismissed/);
  assert.ok(!existsSync(report));
  const ledger = new Database(join(output, 'announcements-2026.sqlite'), { readonly: true });
  try {
    assert.deepEqual(ledger.query('SELECT kind FROM events').all(), [{ kind: 'stop' }]);
  } finally {
    ledger.close();
  }
  assert.ok(readFileSync(pathOf(data)).equals(before));
  console.log('Packed 2026 CLI and skill passed on', process.platform, manifest.version);
} finally {
  await removeTempDir(root);
}
