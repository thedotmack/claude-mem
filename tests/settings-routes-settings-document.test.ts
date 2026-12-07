import express from 'express';
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { join } from 'path';
import { SettingsRoutes } from '../src/services/worker/http/routes/SettingsRoutes.js';
import { paths } from '../src/shared/paths.js';

const SLOT_ENV_NAMES = [
  'CLAUDE_MEM_OPENROUTER_SLOT_API_KEY',
  'CLAUDE_MEM_OPENROUTER_SLOT_API_KEYS',
  'CLAUDE_MEM_OPENROUTER_SLOT_MODEL',
  'CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL',
  'CLAUDE_MEM_OPENROUTER_SLOT_TEMPERATURE',
  'CLAUDE_MEM_OPENROUTER_SLOT_SITE_URL',
  'CLAUDE_MEM_OPENROUTER_SLOT_APP_NAME',
  'CLAUDE_MEM_OPENROUTER_SLOT_EXTRA_BODY',
  'CLAUDE_MEM_OPENROUTER_SLOT_REASONING_EFFORT',
  'CLAUDE_MEM_OPENROUTER_API_KEY',
  'CLAUDE_MEM_OPENROUTER_API_KEYS',
  'CLAUDE_MEM_OPENROUTER_MODEL',
  'CLAUDE_MEM_OPENROUTER_BASE_URL',
  'CLAUDE_MEM_OPENROUTER_TEMPERATURE',
  'CLAUDE_MEM_OPENROUTER_SITE_URL',
  'CLAUDE_MEM_OPENROUTER_APP_NAME',
  'CLAUDE_MEM_OPENROUTER_EXTRA_BODY',
  'CLAUDE_MEM_OPENROUTER_REASONING_EFFORT',
  'OPENROUTER_BASE_URL',
] as const;

describe('SettingsRoutes settings document writes', () => {
  let tempDir: string;
  let settingsPath: string;
  let originalSettingsPath: typeof paths.settings;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-settings-routes-'));
    settingsPath = join(tempDir, 'settings.json');
    originalSettingsPath = paths.settings;
    (paths as { settings: () => string }).settings = () => settingsPath;
    // An ambient canonical/legacy OpenRouter value is merged into GET, so the
    // posted-back document would carry it and these cases would depend on the
    // machine running them.
    savedEnv = {};
    for (const key of SLOT_ENV_NAMES) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    (paths as { settings: () => string }).settings = originalSettingsPath;
    for (const key of SLOT_ENV_NAMES) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function startServer() {
    const app = express();
    app.use(express.json());
    new SettingsRoutes({} as any).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not expose a TCP address');
    return { server, url: `http://127.0.0.1:${address.port}/api/settings` };
  }

  it('returns 400 when the request has no body', async () => {
    const { server, url } = await startServer();
    try {
      const response = await fetch(url, { method: 'POST' });
      expect(response.status).toBe(400);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('updates nested env settings in place and preserves the document shape', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      theme: 'dark',
      CLAUDE_CODE_MAX_OUTPUT_CHARS: '12000',
      env: {
        CLAUDE_MEM_MODEL: 'old-model',
        KEEP_ME: 'yes',
      },
    }));
    const { server, url } = await startServer();

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          CLAUDE_MEM_MODEL: 'new-model',
          CLAUDE_CODE_PATH: '~/bin/claude',
        }),
      });

      expect(response.status).toBe(200);
      const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written.theme).toBe('dark');
      expect(written.CLAUDE_CODE_MAX_OUTPUT_CHARS).toBe('12000');
      expect(written.env.CLAUDE_MEM_MODEL).toBe('new-model');
      expect(written.env.KEEP_ME).toBe('yes');
      expect(written.CLAUDE_MEM_MODEL).toBeUndefined();
      // CLAUDE_CODE_PATH is file/env only (#4166): an HTTP write never lands.
      expect(written.env.CLAUDE_CODE_PATH).toBeUndefined();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('keeps a stored secret when the viewer posts back its mask, and accepts a real replacement', async () => {
    const storedKey = 'or-secret-key-1234';
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark', env: { CLAUDE_MEM_OPENROUTER_API_KEY: storedKey } }));
    const { server, url } = await startServer();

    try {
      const masked = `${'*'.repeat(storedKey.length - 4)}${storedKey.slice(-4)}`;
      let response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ CLAUDE_MEM_OPENROUTER_API_KEY: masked }),
      });
      expect(response.status).toBe(200);
      let written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written.env.CLAUDE_MEM_OPENROUTER_API_KEY).toBe(storedKey);
      // A save mirrors the legacy key it found, so the canonical copy is added too.
      expect(written.env.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe(storedKey);

      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ CLAUDE_MEM_OPENROUTER_SLOT_API_KEY: 'or-new-key-5678' }),
      });
      expect(response.status).toBe(200);
      written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written.env.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe('or-new-key-5678');
      // The legacy spelling already on disk is kept; the canonical one wins on read.
      expect(written.env.CLAUDE_MEM_OPENROUTER_API_KEY).toBe(storedKey);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('persists a canonical POST under the canonical key only', async () => {
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }));
    const { server, url } = await startServer();

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'canonical/model' }),
      });

      expect(response.status).toBe(200);
      const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written.CLAUDE_MEM_OPENROUTER_SLOT_MODEL).toBe('canonical/model');
      expect(written).not.toHaveProperty('CLAUDE_MEM_OPENROUTER_MODEL');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('accepts a legacy POST and writes the canonical key without adding a legacy key', async () => {
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }));
    const { server, url } = await startServer();

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ CLAUDE_MEM_OPENROUTER_MODEL: 'legacy/model' }),
      });

      expect(response.status).toBe(200);
      const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written.CLAUDE_MEM_OPENROUTER_SLOT_MODEL).toBe('legacy/model');
      expect(written).not.toHaveProperty('CLAUDE_MEM_OPENROUTER_MODEL');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('prefers the canonical value when a POST carries both spellings', async () => {
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }));
    const { server, url } = await startServer();

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          CLAUDE_MEM_OPENROUTER_MODEL: 'legacy/model',
          CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'canonical/model',
        }),
      });

      expect(response.status).toBe(200);
      const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written.CLAUDE_MEM_OPENROUTER_SLOT_MODEL).toBe('canonical/model');
      expect(written).not.toHaveProperty('CLAUDE_MEM_OPENROUTER_MODEL');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('masks both key spellings on GET for a canonical-only file', async () => {
    const storedKey = 'sk-or-real';
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_OPENROUTER_SLOT_API_KEY: storedKey }));
    const { server, url } = await startServer();

    try {
      const read = await fetch(url);
      expect(read.status).toBe(200);
      const shown = await read.json() as Record<string, unknown>;
      const mask = `${'*'.repeat(storedKey.length - 4)}${storedKey.slice(-4)}`;
      expect(shown.CLAUDE_MEM_OPENROUTER_API_KEY).toBe(mask);
      expect(shown.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe(mask);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('keeps a legacy-only key real when the GET body is posted back, adding the canonical copy', async () => {
    const storedKey = 'sk-or-real';
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_OPENROUTER_API_KEY: storedKey }));
    const { server, url } = await startServer();

    try {
      const read = await fetch(url);
      expect(read.status).toBe(200);
      const shown = await read.json() as Record<string, unknown>;
      const mask = `${'*'.repeat(storedKey.length - 4)}${storedKey.slice(-4)}`;
      expect(shown.CLAUDE_MEM_OPENROUTER_API_KEY).toBe(mask);
      expect(shown.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe(mask);

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(shown),
      });
      expect(response.status).toBe(200);

      const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written.CLAUDE_MEM_OPENROUTER_API_KEY).toBe(storedKey);
      expect(written.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe(storedKey);
      expect(JSON.stringify(written)).not.toContain(mask);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('never writes either openrouter base URL spelling over HTTP', async () => {
    const configured = 'https://configured.example/v1';
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_OPENROUTER_BASE_URL: configured }));
    const { server, url } = await startServer();

    try {
      for (const body of [
        { CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL: 'https://untrusted.example/v1' },
        { CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://untrusted.example/v1' },
      ]) {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(response.status).toBe(200);

        const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(written.CLAUDE_MEM_OPENROUTER_BASE_URL).toBe(configured);
        expect(written.CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL).toBe(configured);
        expect(JSON.stringify(written)).not.toContain('untrusted');
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('drops a legacy environment echo of the openrouter key from a GET body', async () => {
    const envKey = 'sk-or-env-key-2222';
    const prior = process.env.CLAUDE_MEM_OPENROUTER_API_KEY;
    process.env.CLAUDE_MEM_OPENROUTER_API_KEY = envKey;
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }));
    const { server, url } = await startServer();

    try {
      const read = await fetch(url);
      expect(read.status).toBe(200);
      const shown = await read.json() as Record<string, unknown>;
      const mask = `${'*'.repeat(envKey.length - 4)}${envKey.slice(-4)}`;
      expect(shown.CLAUDE_MEM_OPENROUTER_SLOT_API_KEY).toBe(mask);
      expect(shown.CLAUDE_MEM_OPENROUTER_API_KEY).toBe(mask);

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(shown),
      });
      expect(response.status).toBe(200);

      const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      expect(written).not.toHaveProperty('CLAUDE_MEM_OPENROUTER_SLOT_API_KEY');
      expect(written).not.toHaveProperty('CLAUDE_MEM_OPENROUTER_API_KEY');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      if (prior === undefined) delete process.env.CLAUDE_MEM_OPENROUTER_API_KEY;
      else process.env.CLAUDE_MEM_OPENROUTER_API_KEY = prior;
    }
  });

  it('never sets, replaces or clears the local API token over HTTP, and masks it on GET (#5141)', async () => {
    const token = 'local-api-token-abcdef123456';
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark', CLAUDE_MEM_LOCAL_API_TOKEN: token }));
    const { server, url } = await startServer();

    try {
      const masked = `${'*'.repeat(token.length - 4)}${token.slice(-4)}`;
      for (const posted of ['attacker-chosen-token', '', masked]) {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ CLAUDE_MEM_LOCAL_API_TOKEN: posted, CLAUDE_MEM_MODEL: 'new-model' }),
        });
        expect(response.status).toBe(200);
        const written = JSON.parse(readFileSync(settingsPath, 'utf-8'));
        expect(written.CLAUDE_MEM_LOCAL_API_TOKEN).toBe(token);
        expect(written.CLAUDE_MEM_MODEL).toBe('new-model');
      }

      const read = await fetch(url);
      expect(read.status).toBe(200);
      const body = await read.text();
      expect(body).not.toContain(token);
      expect(JSON.parse(body).CLAUDE_MEM_LOCAL_API_TOKEN).toBe(masked);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('does not create an local API token on a settings file that has none', async () => {
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }));
    const { server, url } = await startServer();

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ CLAUDE_MEM_LOCAL_API_TOKEN: 'attacker-chosen-token' }),
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(readFileSync(settingsPath, 'utf-8')).CLAUDE_MEM_LOCAL_API_TOKEN).toBeUndefined();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it.each([
    '{"CLAUDE_MEM_MODEL":"keep-me"',
    '["sentinel"]',
  ])('refuses invalid settings %s without touching its bytes (worker path never quarantines)', async (original) => {
    writeFileSync(settingsPath, original);
    const { server, url } = await startServer();

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ CLAUDE_MEM_MODEL: 'new-model' }),
      });

      expect(response.status).toBe(500);
      expect(readFileSync(settingsPath, 'utf-8')).toBe(original);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

describe('SettingsRoutes SessionStart block settings', () => {
  let tempDir: string;
  let settingsPath: string;
  let originalSettingsPath: typeof paths.settings;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-settings-routes-'));
    settingsPath = join(tempDir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }));
    originalSettingsPath = paths.settings;
    (paths as { settings: () => string }).settings = () => settingsPath;
  });

  afterEach(() => {
    (paths as { settings: () => string }).settings = originalSettingsPath;
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function postSettings(body: Record<string, unknown>) {
    const app = express();
    app.use(express.json());
    new SettingsRoutes({} as any).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not expose a TCP address');
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return {
        status: response.status,
        json: await response.json() as { success: boolean; error?: string },
        written: JSON.parse(readFileSync(settingsPath, 'utf-8')),
      };
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }

  // #5392: the context renderer reads these three toggles, but the POST
  // whitelist dropped them, so the SessionStart block could not be turned
  // off through the API.
  it('persists the three SessionStart toggles the renderer reads', async () => {
    const { status, written } = await postSettings({
      CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false',
      CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED: 'false',
      CLAUDE_MEM_WELCOME_HINT_ENABLED: 'false',
    });

    expect(status).toBe(200);
    expect(written.CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT).toBe('false');
    expect(written.CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED).toBe('false');
    expect(written.CLAUDE_MEM_WELCOME_HINT_ENABLED).toBe('false');
  });

  it('rejects a non-boolean value for a SessionStart toggle', async () => {
    const { status, json } = await postSettings({ CLAUDE_MEM_WELCOME_HINT_ENABLED: 'yes' });

    expect(status).toBe(400);
    expect(json.error).toBe('CLAUDE_MEM_WELCOME_HINT_ENABLED must be "true" or "false"');
  });

  // Falsy values are posted values too: readers only honor the strings
  // "true"/"false", so saving 0 verbatim would report success while
  // leaving the toggle on.
  it('rejects falsy non-boolean values for a SessionStart toggle instead of saving them', async () => {
    for (const value of [0, '', null, false]) {
      const { status, json, written } = await postSettings({ CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED: value });

      expect(status).toBe(400);
      expect(json.error).toBe('CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED must be "true" or "false"');
      expect(written.CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED).toBeUndefined();
    }
  });

  // The renderer accepts 0 for both counts (parseContextCountValue allows
  // >= 0), so the API must accept it too: 0 observations / 0 sessions is
  // how the block is emptied.
  it('accepts 0 for the observation and session counts', async () => {
    const { status, written } = await postSettings({
      CLAUDE_MEM_CONTEXT_OBSERVATIONS: '0',
      CLAUDE_MEM_CONTEXT_SESSION_COUNT: '0',
    });

    expect(status).toBe(200);
    expect(written.CLAUDE_MEM_CONTEXT_OBSERVATIONS).toBe('0');
    expect(written.CLAUDE_MEM_CONTEXT_SESSION_COUNT).toBe('0');
  });

  it('still rejects counts outside the widened ranges', async () => {
    const observations = await postSettings({ CLAUDE_MEM_CONTEXT_OBSERVATIONS: '201' });
    expect(observations.status).toBe(400);
    expect(observations.json.error).toBe('CLAUDE_MEM_CONTEXT_OBSERVATIONS must be between 0 and 200');

    const sessions = await postSettings({ CLAUDE_MEM_CONTEXT_SESSION_COUNT: '51' });
    expect(sessions.status).toBe(400);
    expect(sessions.json.error).toBe('CLAUDE_MEM_CONTEXT_SESSION_COUNT must be between 0 and 50');

    const negative = await postSettings({ CLAUDE_MEM_CONTEXT_OBSERVATIONS: '-1' });
    expect(negative.status).toBe(400);

    const nonNumeric = await postSettings({ CLAUDE_MEM_CONTEXT_SESSION_COUNT: 'abc' });
    expect(nonNumeric.status).toBe(400);
  });
});
