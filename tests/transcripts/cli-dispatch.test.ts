import { describe, it, expect, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { runTranscriptCommand } from '../../src/services/transcripts/cli.js';
import { DEFAULT_CONFIG_PATH } from '../../src/services/transcripts/config.js';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import { parseWorkerServiceCommand } from '../../src/services/worker-service.js';

describe('npx claude-mem transcript watch fallback (2450)', () => {
  it('preserves the explicit version command when the worker is imported as a library', () => {
    expect(parseWorkerServiceCommand(['--version'])).toEqual({ command: '--version', args: [] });
  });

  it('parseWorkerServiceCommand routes "transcript <sub>" argv to command=transcript + args=[sub, ...]', () => {
    const parsedWatch = parseWorkerServiceCommand(['transcript', 'watch']);
    expect(parsedWatch.command).toBe('transcript');
    expect(parsedWatch.args).toEqual(['watch']);

    const parsedInit = parseWorkerServiceCommand([
      'transcript',
      'init',
      '--config',
      '/tmp/example.json',
    ]);
    expect(parsedInit.command).toBe('transcript');
    expect(parsedInit.args).toEqual(['init', '--config', '/tmp/example.json']);

    const parsedValidate = parseWorkerServiceCommand(['transcript', 'validate']);
    expect(parsedValidate.command).toBe('transcript');
    expect(parsedValidate.args).toEqual(['validate']);
  });

  it('runTranscriptCommand("init", …) writes a default config (dispatch target works end-to-end)', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'claude-mem-transcript-cli-'));
    const configPath = join(tmpDir, 'transcript-watch.json');
    try {
      const exitCode = await runTranscriptCommand('init', ['--config', configPath]);
      expect(exitCode).toBe(0);
      expect(existsSync(configPath)).toBe(true);
      const parsed = JSON.parse(readFileSync(configPath, 'utf-8'));
      expect(parsed).toHaveProperty('watches');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('transcript watch applies the worker\'s default-off Codex gate', () => {
  it('does not tail the canonical Codex watch with default settings, and says why', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'claude-mem-transcript-codex-gate-'));
    const configPath = join(tmpDir, 'transcript-watch.json');
    writeFileSync(configPath, JSON.stringify({
      version: 1,
      stateFile: join(tmpDir, 'state.json'),
      // What older installers wrote: native hooks already capture these sessions.
      watches: [{ name: 'codex', path: '~/.codex/sessions/**/*.jsonl', schema: { name: 'codex', events: [] } }],
    }));
    // Never tail the real ~/.codex, even if the gate were missing.
    const start = spyOn(TranscriptWatcher.prototype, 'start').mockImplementation(async () => {});
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const outcome = await Promise.race([
        runTranscriptCommand('watch', ['--config', configPath]),
        new Promise(resolve => setTimeout(() => resolve('still watching'), 2000)),
      ]);
      expect(outcome).toBe(1);
      expect(start).not.toHaveBeenCalled();
      expect(log.mock.calls.flat().join('\n')).toContain('CLAUDE_MEM_CODEX_SUBAGENT_INGESTION=true');
    } finally {
      start.mockRestore();
      log.mockRestore();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

async function withDefaultConfigSentinel(fn: (sentinel: string) => Promise<void>): Promise<void> {
  const previous = existsSync(DEFAULT_CONFIG_PATH) ? readFileSync(DEFAULT_CONFIG_PATH, 'utf-8') : null;
  const sentinel = JSON.stringify({ sentinel: 'preserve-default-config' });
  mkdirSync(dirname(DEFAULT_CONFIG_PATH), { recursive: true });
  writeFileSync(DEFAULT_CONFIG_PATH, sentinel);
  try {
    await fn(sentinel);
  } finally {
    if (previous !== null) {
      writeFileSync(DEFAULT_CONFIG_PATH, previous);
    } else {
      rmSync(DEFAULT_CONFIG_PATH, { force: true });
    }
  }
}

describe('transcript CLI --config flag handling', () => {
  it('accepts --config=<path> (including "=" in the path) on init without touching the default config', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'claude-mem-transcript-eq-init-'));
    const configPath = join(tmpDir, 'team=custom-watch.json');
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      await withDefaultConfigSentinel(async (sentinel) => {
        const exitCode = await runTranscriptCommand('init', [`--config=${configPath}`]);
        expect(exitCode).toBe(0);
        expect(existsSync(configPath)).toBe(true);
        expect(JSON.parse(readFileSync(configPath, 'utf-8'))).toHaveProperty('watches');
        expect(readFileSync(DEFAULT_CONFIG_PATH, 'utf-8')).toBe(sentinel);
      });
    } finally {
      log.mockRestore();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('accepts --config=<path> on validate and watch without touching the default config', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'claude-mem-transcript-eq-use-'));
    const configPath = join(tmpDir, 'custom-watch.json');
    writeFileSync(configPath, JSON.stringify({ version: 1, watches: [] }));
    const start = spyOn(TranscriptWatcher.prototype, 'start').mockImplementation(async () => {});
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      await withDefaultConfigSentinel(async (sentinel) => {
        expect(await runTranscriptCommand('validate', [`--config=${configPath}`])).toBe(0);
        expect(await runTranscriptCommand('watch', [`--config=${configPath}`])).toBe(1);
        expect(start).not.toHaveBeenCalled();
        const logged = log.mock.calls.flat().join('\n');
        expect(logged).toContain(`Config OK: ${configPath}`);
        expect(logged).toContain(`No active transcript watches in ${configPath}`);
        expect(readFileSync(DEFAULT_CONFIG_PATH, 'utf-8')).toBe(sentinel);
      });
    } finally {
      start.mockRestore();
      log.mockRestore();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  for (const subcommand of ['init', 'watch', 'validate'] as const) {
    it(`rejects missing --config values and unknown arguments on "${subcommand}" without touching the default config`, async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), `claude-mem-transcript-invalid-${subcommand}-`));
      const unusedPath = join(tmpDir, 'should-not-be-written.json');
      const cases: Array<{ args: string[]; expectedError: string }> = [
        { args: ['--config'], expectedError: '--config requires a value' },
        { args: ['--config='], expectedError: '--config requires a value' },
        { args: ['--config', ''], expectedError: '--config requires a value' },
        { args: ['--config', '   '], expectedError: '--config requires a value' },
        { args: ['--config', '--other'], expectedError: '--config requires a value' },
        { args: ['--config', unusedPath, '--config'], expectedError: '--config requires a value' },
        { args: ['--confg', unusedPath], expectedError: 'Unknown argument: --confg' },
        { args: ['--config', unusedPath, '--unknown'], expectedError: 'Unknown argument: --unknown' },
        { args: [unusedPath], expectedError: `Unknown argument: ${unusedPath}` },
      ];
      const start = spyOn(TranscriptWatcher.prototype, 'start').mockImplementation(async () => {});
      const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
      try {
        await withDefaultConfigSentinel(async (sentinel) => {
          for (const { args, expectedError } of cases) {
            errorSpy.mockClear();
            const exitCode = await runTranscriptCommand(subcommand, args);
            expect(exitCode).toBe(1);
            expect(start).not.toHaveBeenCalled();
            expect(existsSync(unusedPath)).toBe(false);
            expect(readFileSync(DEFAULT_CONFIG_PATH, 'utf-8')).toBe(sentinel);
            const stderr = errorSpy.mock.calls.flat().join('\n');
            expect(stderr).toContain(expectedError);
            expect(stderr).toContain('Usage: claude-mem transcript <init|watch|validate> [--config <path>]');
          }
        });
      } finally {
        start.mockRestore();
        errorSpy.mockRestore();
        rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  }

  it('preserves default config path compatibility when --config is omitted', async () => {
    const previous = existsSync(DEFAULT_CONFIG_PATH) ? readFileSync(DEFAULT_CONFIG_PATH, 'utf-8') : null;
    rmSync(DEFAULT_CONFIG_PATH, { force: true });
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await runTranscriptCommand('init', [])).toBe(0);
      expect(existsSync(DEFAULT_CONFIG_PATH)).toBe(true);
      expect(await runTranscriptCommand('validate', [])).toBe(0);
    } finally {
      log.mockRestore();
      if (previous !== null) {
        writeFileSync(DEFAULT_CONFIG_PATH, previous);
      } else {
        rmSync(DEFAULT_CONFIG_PATH, { force: true });
      }
    }
  });
});
