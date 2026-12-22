import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const SCRIPT = readFileSync(path.join(import.meta.dir, '..', 'openclaw', 'install.sh'), 'utf8');

function extract(name: string): string {
  const match = SCRIPT.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm'));
  if (!match) throw new Error(`${name}() not found in openclaw/install.sh`);
  return match[0];
}

const temps: string[] = [];
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** Calls run_downloaded_installer with a stand-in curl that writes `body`, then exits with `curlExit`. */
function runInstaller(body: string, curlExit = 0) {
  const home = mkdtempSync(path.join(tmpdir(), 'openclaw-installer-'));
  temps.push(home);
  const bin = path.join(home, 'bin'), downloads = path.join(home, 'downloads'), ran = path.join(home, 'ran');
  mkdirSync(bin);
  mkdirSync(downloads);
  writeFileSync(path.join(home, 'body.sh'), body);
  writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\ncat "$HOME/body.sh" > "$4"\nexit ${curlExit}\n`);
  chmodSync(path.join(bin, 'curl'), 0o755);
  // The script itself arrives on stdin, as with `curl ... | bash`.
  const script = [
    'set -euo pipefail', 'CLEANUP_DIRS=()', 'error() { :; }',
    extract('register_cleanup_dir'), extract('cleanup_on_exit'), 'trap cleanup_on_exit EXIT', extract('run_downloaded_installer'),
    'if run_downloaded_installer https://example.test/install sh; then echo installed; else echo failed; fi',
    'echo "rest of script ran"', '',
  ].join('\n');
  const result = spawnSync('bash', [], {
    input: script, encoding: 'utf8',
    env: { ...process.env, HOME: home, TMPDIR: downloads, RAN: ran, PATH: `${bin}:${process.env.PATH}` },
  });
  const leftovers = spawnSync('ls', ['-A', downloads], { encoding: 'utf8' }).stdout.trim();
  return { stdout: result.stdout.trim().split('\n'), ran: existsSync(ran), leftovers };
}

describe.skipIf(process.platform === 'win32')('openclaw install.sh run_downloaded_installer', () => {
  it('runs a complete download and removes it afterwards', () => {
    expect(runInstaller('touch "$RAN"\n')).toEqual({ stdout: ['installed', 'rest of script ran'], ran: true, leftovers: '' });
  });

  it('never runs a download that was cut off', () => {
    expect(runInstaller('touch "$RAN"\n', 18)).toEqual({ stdout: ['failed', 'rest of script ran'], ran: false, leftovers: '' });
  });

  it('reports an installer that fails', () => {
    expect(runInstaller('exit 3\n').stdout).toEqual(['failed', 'rest of script ran']);
  });

  it('keeps the installer from reading the rest of our piped script', () => {
    expect(runInstaller('cat > /dev/null\ntouch "$RAN"\n').stdout).toEqual(['installed', 'rest of script ran']);
  });
});
