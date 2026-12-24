import { expect, it } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STANDUP = join(import.meta.dir, '../../plugin/skills/standup/standup.mjs');

it('standup watch returns with the summation when the room closes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'standup-watch-'));
  const room = ['--file', join(dir, 'STANDUP.md')];
  const watcher = () => spawn('node', [STANDUP, 'watch', '--agent', 'feature', '--interval', '0.1', '--timeout', '8', ...room]);
  let watch: ReturnType<typeof watcher> | undefined;
  try {
    spawnSync('node', [STANDUP, 'open', '--agent', 'main', '--goal', 'g', '--prompt', 'p', ...room]);
    watch = watcher();
    let output = '';
    watch.stdout.on('data', chunk => { output += chunk; });
    const exited = new Promise(resolve => watch!.on('close', resolve));
    // "watching …" is printed once the baseline is read.
    await new Promise(resolve => watch!.stderr.once('data', resolve));
    spawnSync('node', [STANDUP, 'summation', '--agent', 'main', '--text', 'Build on main.\n\n## SUMMATION details\nRun tests.', ...room]);
    expect(await exited).toBe(0);
    expect(output).toMatch(/^## SUMMATION\n\n_by main — \S+_\n\nBuild on main\.\n\n## SUMMATION details\nRun tests\.\n$/);
  } finally {
    watch?.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
