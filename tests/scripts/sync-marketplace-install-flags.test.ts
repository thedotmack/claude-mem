import { expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';

const SCRIPTS_DIR = join(import.meta.dir, '..', '..', 'scripts');

// Runs the real script from a tiny checkout into a throwaway home, with a stub
// `bun` that records where it ran and what it was asked to do. The stub is a
// shell script; on Windows the CI job runs the script with the real bun.
test.skipIf(process.platform === 'win32')('both marketplace sync installs run with lifecycle scripts off', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'claude-mem-sync-install-')));
  try {
    const checkout = join(root, 'checkout');
    const home = join(root, 'home');
    const stubBin = join(root, 'bin');
    const installLog = join(root, 'installs.log');
    mkdirSync(join(checkout, 'scripts'), { recursive: true });
    mkdirSync(join(checkout, 'plugin', '.claude-plugin'), { recursive: true });
    mkdirSync(home);
    mkdirSync(stubBin);
    for (const script of ['sync-marketplace.cjs', 'mirror-dir.cjs']) {
      cpSync(join(SCRIPTS_DIR, script), join(checkout, 'scripts', script));
    }
    writeFileSync(join(checkout, 'plugin', '.claude-plugin', 'plugin.json'), '{"version":"1.2.3"}');
    writeFileSync(join(stubBin, 'bun'), '#!/bin/sh\necho "$PWD: $*" >> "$INSTALL_LOG"\n', { mode: 0o755 });

    const sync = spawnSync('node', [join(checkout, 'scripts', 'sync-marketplace.cjs')], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        HOME: home,
        PATH: `${stubBin}${delimiter}${process.env.PATH}`,
        INSTALL_LOG: installLog,
      },
    });

    expect(sync.stderr).toBe('');
    expect(sync.status).toBe(0);
    const plugins = join(home, '.claude', 'plugins');
    expect(readFileSync(installLog, 'utf-8').trim().split('\n')).toEqual([
      `${join(plugins, 'marketplaces', 'thedotmack')}: install --ignore-scripts`,
      `${join(plugins, 'cache', 'thedotmack', 'claude-mem', '1.2.3')}: install --ignore-scripts`,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
