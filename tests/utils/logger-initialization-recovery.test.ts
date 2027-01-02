import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// A separate real Bun process gives each case its own logger singleton and
// frozen data-directory settings. Directory failures and repairs use real FS.
const loggerUrl = pathToFileURL(fileURLToPath(new URL('../../src/utils/logger.ts', import.meta.url))).href;

it.each([
  ['DEBUG', 'INFO', ['debug line', 'info line']],
  ['ERROR', 'DEBUG', []],
  [undefined, 'DEBUG', ['debug line', 'info line']],
])('writes at CLAUDE_MEM_LOG_LEVEL=%p from the environment over %p in settings.json', (environment, saved, expected) => {
  const root = mkdtempSync(join(tmpdir(), 'claude-mem-logger-level-'));
  try {
    writeFileSync(join(root, 'settings.json'), JSON.stringify({ CLAUDE_MEM_LOG_LEVEL: saved }));
    const child = spawnSync(process.execPath, ['-e', `
      const { logger } = await import(${JSON.stringify(loggerUrl)});
      logger.debug('SYSTEM', 'debug line');
      logger.info('SYSTEM', 'info line');
    `], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: root, CLAUDE_MEM_LOG_LEVEL: environment },
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(child.status, child.stderr).toBe(0);
    const logs = join(root, 'logs');
    const text = existsSync(logs) ? readdirSync(logs).map(file => readFileSync(join(logs, file), 'utf8')).join('') : '';
    expect(['debug line', 'info line'].filter(line => text.includes(line))).toEqual(expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function runLogger(mode: 'repaired' | 'happy' | 'persistent') {
  const root = mkdtempSync(join(tmpdir(), 'claude-mem-logger-recovery-'));
  try {
    const home = join(root, 'home');
    mkdirSync(home);
    const driver = join(root, 'driver.ts');
    writeFileSync(driver, `
      import { logger } from ${JSON.stringify(loggerUrl)};
      import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const data = process.env.CLAUDE_MEM_DATA_DIR!;
      const mode = process.env.LOGGER_TEST_MODE;
      if (mode !== 'happy') writeFileSync(data, 'owned blocking file');
      logger.info('SYSTEM', 'logger-owned-first');
      if (mode === 'repaired') {
        rmSync(data);
        mkdirSync(data);
      }
      logger.info('SYSTEM', 'logger-owned-second');
      logger.info('SYSTEM', 'logger-owned-third');
      const logs = join(data, 'logs');
      const files = existsSync(logs) ? readdirSync(logs) : [];
      const text = files.map(file => readFileSync(join(logs, file), 'utf8')).join('');
      console.log(JSON.stringify({ files, text }));
    `);
    const child = spawnSync(process.execPath, [driver], {
      cwd: root,
      env: {
        PATH: dirname(process.execPath),
        HOME: home,
        USERPROFILE: home,
        TMPDIR: root,
        TEMP: root,
        TMP: root,
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        CLAUDE_MEM_DATA_DIR: join(root, 'data'),
        CLAUDE_MEM_TELEMETRY_ENABLED: 'false',
        CLAUDE_MEM_TRACE_ENABLED: 'false',
        LOGGER_TEST_MODE: mode,
      },
      encoding: 'utf8',
      timeout: 3000,
    });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    return {
      ...JSON.parse(child.stdout) as { files: string[]; text: string },
      stderr: child.stderr,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('logger initialization recovery', () => {
  it('resumes file logging after the same process repairs its data directory', () => {
    const result = runLogger('repaired');
    expect(result.files.length).toBe(1);
    expect(result.text).not.toContain('logger-owned-first');
    expect(result.text).toContain('logger-owned-second');
    expect(result.text).toContain('logger-owned-third');
    expect(result.stderr).toContain('logger-owned-first');
    expect(result.stderr).not.toContain('logger-owned-second');
    expect(result.stderr.match(/Failed to initialize log file:/g)?.length).toBe(1);
  });

  it('writes every message when initial directory creation succeeds', () => {
    const result = runLogger('happy');
    expect(result.files.length).toBe(1);
    expect(result.text).toContain('logger-owned-first');
    expect(result.text).toContain('logger-owned-second');
    expect(result.text).toContain('logger-owned-third');
    expect(result.stderr).toBe('');
  });

  it('keeps stderr fallback and one initialization diagnostic for persistent failure', () => {
    const result = runLogger('persistent');
    expect(result.files).toEqual([]);
    expect(result.text).toBe('');
    expect(result.stderr).toContain('logger-owned-first');
    expect(result.stderr).toContain('logger-owned-second');
    expect(result.stderr).toContain('logger-owned-third');
    expect(result.stderr.match(/Failed to initialize log file:/g)?.length).toBe(1);
  });

  // The logs sit under the data directory and can hold absolute paths and
  // captured content, so they are created owner-only like the data dir itself
  // (ensurePrivateDir). Windows applies no mode; the profile ACL bounds it there.
  (process.platform === 'win32' ? it.skip : it)('creates the logs directory owner-only', () => {
    const root = mkdtempSync(join(tmpdir(), 'claude-mem-logger-mode-'));
    try {
      const home = join(root, 'home');
      mkdirSync(home);
      const dataDir = join(root, 'data');
      const driver = join(root, 'driver.ts');
      writeFileSync(driver, `
        import { logger } from ${JSON.stringify(loggerUrl)};
        logger.info('SYSTEM', 'logger-owned');
      `);
      const child = spawnSync(process.execPath, [driver], {
        cwd: root,
        env: {
          PATH: dirname(process.execPath),
          HOME: home,
          USERPROFILE: home,
          TMPDIR: root,
          TEMP: root,
          TMP: root,
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          CLAUDE_MEM_DATA_DIR: dataDir,
          CLAUDE_MEM_TELEMETRY_ENABLED: 'false',
          CLAUDE_MEM_TRACE_ENABLED: 'false',
        },
        encoding: 'utf8',
        timeout: 3000,
      });
      expect(child.status).toBe(0);
      const mode = statSync(join(dataDir, 'logs')).mode & 0o777;
      expect(mode).toBe(0o700);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
