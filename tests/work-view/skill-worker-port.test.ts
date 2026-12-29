import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDefaultWorkerPort } from '../../src/shared/install-port.js';
import { resolvePythonCommand } from '../../src/services/work-view/python.js';
import { getProjectName } from '../../src/utils/project-name.js';

const skills = join(import.meta.dir, '..', '..', 'plugin', 'skills');
const python = await resolvePythonCommand();
const windows = { platform: 'win32' as const, uid: null };

const ownerGoalsRequest = `
import os, runpy, sys, urllib.request
from unittest.mock import MagicMock

if sys.argv.pop(1) == "win32":
    os.name = "nt"
    if hasattr(os, "getuid"):
        del os.getuid
else:
    os.getuid = lambda: 1042

def urlopen(request, **kwargs):
    print(request.full_url)
    response = MagicMock()
    response.__enter__.return_value.read.return_value = b'{"focusAreas":[]}'
    return response

urllib.request.urlopen = urlopen
runpy.run_path(sys.argv.pop(1), run_name="__main__")
`;

function runSkillInstall(skill: string, home: string, env: NodeJS.ProcessEnv, platform: 'win32' | 'linux'): string[] {
  const childEnv = {
    ...process.env, HOME: home, USERPROFILE: home, BASH_ENV: undefined,
    CLAUDE_MEM_DATA_DIR: undefined, CLAUDE_MEM_WORKER_PORT: undefined,
    CLAUDE_MEM_WORKER_HOST: undefined, ...env,
  };

  if (skill === 'owner-goals') {
    const script = join(skills, skill, 'scripts', 'save_goals.py');
    const result = spawnSync(python.command, [...python.args, '-c', ownerGoalsRequest, platform, script, '--print-focus-areas'],
      { env: childEnv, encoding: 'utf8' });
    expect(result.error ?? result.stderr).toBe('');
    expect(result.status).toBe(0);
    return [new URL(result.stdout.split(/\r?\n/)[0]).port];
  }

  const doc = readFileSync(join(skills, skill, 'SKILL.md'), 'utf8').replaceAll('\r\n', '\n');
  const snippet = doc.match(/^```bash\r?\n((?:TIMELINE_INSTALL|WORKER_PORT|PORT)=[\s\S]*?)^```/m)?.[1];
  expect(snippet).toBeDefined();
  writeFileSync(join(home, 'platform.cjs'), platform === 'win32'
    ? 'Object.defineProperty(process, "platform", { value: "win32" }); delete process.getuid;'
    : 'process.getuid = () => 1042;');
  // Execute the documented assignment. Stub cloud-sync's curl so it makes no request.
  const portVariable = skill === 'cloud-sync' ? '$PORT' : '$WORKER_PORT';
  const databaseVariable = skill === 'timeline-report' ? ' "$TIMELINE_DB_PATH"' : '';
  const shell = `set -eo pipefail\ncurl() { cat >/dev/null; }\n${snippet}\nprintf '%s\\n' "${portVariable}"${databaseVariable}`;
  const result = spawnSync('bash', ['-s'], {
    cwd: home, env: { ...childEnv, NODE_OPTIONS: '--require=./platform.cjs' },
    input: shell, encoding: 'utf8',
  });
  expect(result.error ?? result.stderr).toBe('');
  expect(result.status).toBe(0);
  return result.stdout.replace(/\r?\n$/, '').split(/\r?\n/);
}

function skillPort(skill: string, home: string, env: NodeJS.ProcessEnv, platform: 'win32' | 'linux'): string {
  return runSkillInstall(skill, home, env, platform)[0];
}

describe('packaged skill worker port', () => {
  const cases = ['timeline-report', 'weekly-digests', 'ccs-align', 'cloud-sync', 'owner-goals'];
  it.each(cases)('%s uses the worker default when Windows has no UID', (skill) => {
    const home = mkdtempSync(join(tmpdir(), 'skill-port-home-'));
    try {
      let dataDir = join(home, 'Mixed Case');
      while (getDefaultWorkerPort(dataDir, windows) === 37777) dataDir += 'X';
      mkdirSync(dataDir);
      const expected = String(getDefaultWorkerPort(dataDir, windows));
      expect(skillPort(skill, home, { CLAUDE_MEM_DATA_DIR: dataDir + '\\' }, 'win32')).toBe(expected);
      expect(skillPort(skill, home, {}, 'win32')).toBe(String(getDefaultWorkerPort(join(home, '.claude-mem'), windows)));
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it.each(cases)('%s prefers environment then settings and retains the UID default', (skill) => {
    const home = mkdtempSync(join(tmpdir(), 'skill-port-home-'));
    try {
      const dataDir = join(home, 'Custom Data');
      mkdirSync(dataDir);
      const env = { CLAUDE_MEM_DATA_DIR: '~/Custom Data' };
      expect(skillPort(skill, home, env, 'linux')).toBe('37742');

      const defaultDataDir = join(home, '.claude-mem');
      mkdirSync(defaultDataDir);
      writeFileSync(join(defaultDataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '37777' }));
      expect(skillPort(skill, home, {}, 'linux')).toBe('37777');
      expect(skillPort(skill, home, { CLAUDE_MEM_WORKER_PORT: '38443' }, 'linux')).toBe('38443');

      const settings = join(dataDir, 'settings.json');
      writeFileSync(settings, JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '38441' }));
      expect(skillPort(skill, home, env, 'win32')).toBe('38441');
      writeFileSync(settings, '\uFEFF' + JSON.stringify({ env: { CLAUDE_MEM_WORKER_PORT: 38442 } }));
      expect(skillPort(skill, home, env, 'win32')).toBe('38442');
      expect(skillPort(skill, home, { ...env, CLAUDE_MEM_WORKER_PORT: '38443' }, 'win32')).toBe('38443');
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

it('owner-goals sends worker requests past HTTP_PROXY', async () => {
  const home = mkdtempSync(join(tmpdir(), 'owner-goals-proxy-home-'));
  const serve = (paths: string[]) => Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(request) {
    paths.push(new URL(request.url).pathname);
    return Response.json({ focusAreas: [] });
  } });
  const workerPaths: string[] = [];
  const proxyPaths: string[] = [];
  const worker = serve(workerPaths);
  const proxy = serve(proxyPaths);
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  try {
    const child = Bun.spawn([python.command, ...python.args, join(skills, 'owner-goals', 'scripts', 'save_goals.py'), '--print-focus-areas'], {
      env: {
        ...process.env, CLAUDE_MEM_DATA_DIR: home, CLAUDE_MEM_WORKER_HOST: '127.0.0.1', CLAUDE_MEM_WORKER_PORT: String(worker.port),
        HTTP_PROXY: proxyUrl, http_proxy: proxyUrl, NO_PROXY: '', no_proxy: '',
      },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(exitCode, stderr).toBe(0);
    expect({ workerPaths, proxyPaths }).toEqual({ workerPaths: ['/api/work-view'], proxyPaths: [] });
  } finally {
    worker.stop(true);
    proxy.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
});

it('timeline-report selects the active database, not another installation with a valid database', () => {
  const home = mkdtempSync(join(tmpdir(), 'timeline-db-home-'));
  const defaultDir = join(home, '.claude-mem');
  const customDir = join(home, 'Custom Data');
  const defaultDb = join(defaultDir, 'claude-mem.db');
  const customDb = join(customDir, 'claude-mem.db');
  try {
    mkdirSync(defaultDir);
    mkdirSync(customDir);
    for (const [filename, tokens] of [[defaultDb, 2], [customDb, 13]] as const) {
      const db = new Database(filename, { create: true });
      try {
        db.exec('CREATE TABLE observations (discovery_tokens INTEGER NOT NULL)');
        db.run('INSERT INTO observations VALUES (?)', [tokens]);
      } finally { db.close(); }
    }
    writeFileSync(join(customDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '38441' }));

    const sumAt = (filename: string) => {
      const db = new Database(filename, { readonly: true });
      try {
        return db.query('SELECT SUM(discovery_tokens) AS tokens FROM observations').get();
      } finally { db.close(); }
    };
    const [defaultPort, defaultPath] = runSkillInstall('timeline-report', home, {}, 'linux');
    expect([defaultPort, defaultPath, sumAt(defaultPath)]).toEqual(['37742', defaultDb, { tokens: 2 }]);

    const [customPort, customPath] = runSkillInstall(
      'timeline-report', home,
      { CLAUDE_MEM_DATA_DIR: '~/Custom Data', CLAUDE_MEM_WORKER_PORT: '38443' }, 'linux',
    );
    expect([customPort, customPath, sumAt(customPath)]).toEqual(['38443', customDb, { tokens: 13 }]);

    // The worker reads its port from ~/.claude-mem/settings.json even when that file
    // redirects the data directory (getWorkerSettingsPath in src/shared/worker-utils.ts).
    writeFileSync(join(defaultDir, 'settings.json'), '\uFEFF' + JSON.stringify({ env: { CLAUDE_MEM_DATA_DIR: '~/Custom Data', CLAUDE_MEM_WORKER_PORT: '38440' } }));
    const [redirectedPort, redirectedPath] = runSkillInstall('timeline-report', home, {}, 'linux');
    expect([redirectedPort, redirectedPath, sumAt(redirectedPath)]).toEqual(['38440', customDb, { tokens: 13 }]);

    const doc = readFileSync(join(skills, 'timeline-report', 'SKILL.md'), 'utf8');
    expect(doc).toContain('replace `[TIMELINE_DB_PATH]`');
    expect(doc).toContain('sqlite3 -readonly "$TIMELINE_DB_PATH"');
    expect(doc).not.toContain('~/.claude-mem/claude-mem.db');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it('timeline-report never derives a database or guesses a port from a relative data directory', () => {
  const home = mkdtempSync(join(tmpdir(), 'timeline-relative-home-'));
  try {
    const dataDir = join(home, 'relative-data');
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '38441' }));
    const env = { CLAUDE_MEM_DATA_DIR: './relative-data' };
    expect(runSkillInstall('timeline-report', home, { ...env, CLAUDE_MEM_WORKER_PORT: '38443' }, 'linux'))
      .toEqual(['38443', '-']);
    expect(runSkillInstall('timeline-report', home, env, 'linux')).toEqual(['', '-']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it.each(['timeline-report', 'weekly-digests'])('%s names the repository from its subdirectories and worktrees', (skill) => {
  const home = mkdtempSync(join(tmpdir(), 'skill-project-home-'));
  try {
    const repo = join(home, 'my-app');
    const worktree = join(home, 'feature-x');
    const plain = join(home, 'plain folder');
    const packageDir = join('packages', 'api');
    mkdirSync(join(repo, packageDir), { recursive: true });
    mkdirSync(plain);
    writeFileSync(join(repo, packageDir, 'f.txt'), 'x');
    for (const args of [['init', '-q'], ['add', '.'], ['commit', '-qm', 'init'], ['worktree', 'add', '-q', worktree]]) {
      const git = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' });
      expect(git.status, git.stderr).toBe(0);
    }

    const doc = readFileSync(join(skills, skill, 'SKILL.md'), 'utf8').replaceAll('\r\n', '\n');
    const snippet = doc.match(/^### Step 1:[\s\S]*?^```bash\n([\s\S]*?)^```/m)?.[1];
    expect(snippet).toBeDefined();
    const run = (cwd: string) => spawnSync('bash', ['-c', snippet!], { cwd, encoding: 'utf8' }).stdout.trimEnd();

    // Memories are stored under getProjectName's name, so the skill has to ask for that one.
    for (const cwd of [repo, join(repo, packageDir), plain]) {
      expect({ cwd, output: run(cwd) }).toEqual({ cwd, output: getProjectName(cwd) });
    }
    for (const cwd of [worktree, join(worktree, packageDir)]) {
      expect({ cwd, project: run(cwd).split('\n').at(-1) }).toEqual({ cwd, project: 'my-app' });
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
