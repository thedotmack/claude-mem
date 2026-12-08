import { describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// `install --token` spends its one-time token only after every check that can still stop the run. A run that
// aborts (here: --provider gemini with no key, non-interactive) must leave the token unspent, so the same command
// works once the key is saved. Module mocks and install.ts's import-time TTY constant need a fresh Bun process.
if (process.env.CLAUDE_MEM_TOKEN_PREFLIGHT_CHILD !== import.meta.path) {
  describe('install --token pre-flight', () => {
    it('passes in a fresh Bun process', () => {
      const child = Bun.spawnSync({
        cmd: [process.execPath, 'test', '--timeout', '10000', import.meta.path],
        cwd: join(import.meta.dir, '..', '..'),
        env: { ...process.env, CLAUDE_MEM_TOKEN_PREFLIGHT_CHILD: import.meta.path },
        stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 45_000,
      });
      if (child.stdout) process.stdout.write(child.stdout);
      if (child.stderr) process.stderr.write(child.stderr);
      expect(child.exitCode).toBe(0);
    }, 50_000);

    it('runs the token step after the intro, provider validation and the overwrite question', () => {
      const install = readFileSync(join(import.meta.dir, '../../src/npx-cli/commands/install.ts'), 'utf8');
      const run = install.slice(install.indexOf('async function runInstallCommandInner'));
      const token = run.indexOf('await connectWithInstallToken(');
      expect(token).toBeGreaterThan(run.indexOf('validateNonInteractiveProvider(options, summary)'));
      expect(token).toBeGreaterThan(run.indexOf('await playBanner()'));
      expect(token).toBeGreaterThan(run.indexOf('p.intro('));
      expect(token).toBeGreaterThan(run.indexOf("message: 'Overwrite existing installation?'"));
      expect(token).toBeGreaterThan(run.indexOf('Unknown agent for --ide'));
    });
  });
} else {
  const fixture = mkdtempSync(join(tmpdir(), 'cmem-token-preflight-'));
  for (const key of ['CLAUDE_MEM_GEMINI_API_KEY', 'CLAUDE_MEM_PROVIDER']) delete process.env[key];
  process.env.HOME = fixture;
  process.env.CLAUDE_MEM_DATA_DIR = join(fixture, 'data');
  process.env.CLAUDE_CONFIG_DIR = join(fixture, 'claude');
  process.env.CLAUDE_MEM_TELEMETRY = '0';
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  const installPaths = { ...await import('../../src/npx-cli/utils/paths.js') };
  mock.module('../../src/npx-cli/utils/paths.js', () => ({ ...installPaths, readPluginVersion: () => '0.0.0-test' }));
  const urls: string[] = [];
  spyOn(globalThis, 'fetch').mockImplementation((async (url: unknown) => {
    urls.push(String(url));
    return new Response('{}', { status: 599 });
  }) as typeof fetch);
  const exit = spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`EXIT_${code}`); }) as never);
  const { runInstallCommand } = await import('../../src/npx-cli/commands/install.js');

  describe('install --token pre-flight (child)', () => {
    it('--provider gemini with no key aborts before the token is exchanged', async () => {
      try {
        await expect(runInstallCommand({ provider: 'gemini', providerSource: 'flag', installToken: `cmi_${'a'.repeat(43)}` }))
          .rejects.toThrow('EXIT_1');
        expect(exit).toHaveBeenCalledWith(1);
        expect(urls.filter(url => url.includes('/api/installer/token/'))).toEqual([]);
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    });
  });
}
