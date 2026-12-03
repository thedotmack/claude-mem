import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDefaultWorkerPort } from '../../src/shared/install-port.js';
import { resolvePythonCommand } from '../../src/services/work-view/python.js';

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

function skillPort(skill: string, home: string, env: NodeJS.ProcessEnv, platform: 'win32' | 'linux'): string {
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
    return new URL(result.stdout.split(/\r?\n/)[0]).port;
  }

  const doc = readFileSync(join(skills, skill, 'SKILL.md'), 'utf8').replaceAll('\r\n', '\n');
  const snippet = doc.match(/^```bash\r?\n((?:WORKER_PORT|PORT)=[\s\S]*?)^```/m)?.[1];
  expect(snippet).toBeDefined();
  writeFileSync(join(home, 'platform.cjs'), platform === 'win32'
    ? 'Object.defineProperty(process, "platform", { value: "win32" }); delete process.getuid;'
    : 'process.getuid = () => 1042;');
  // Execute the documented assignment. Stub cloud-sync's curl so it makes no request.
  const shell = `set -eo pipefail\ncurl() { cat >/dev/null; }\n${snippet}\nprintf '%s\\n' "${skill === 'cloud-sync' ? '$PORT' : '$WORKER_PORT'}"`;
  const result = spawnSync('bash', ['-s'], {
    cwd: home, env: { ...childEnv, NODE_OPTIONS: '--require=./platform.cjs' },
    input: shell, encoding: 'utf8',
  });
  expect(result.error ?? result.stderr).toBe('');
  expect(result.status).toBe(0);
  return result.stdout.trim();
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
