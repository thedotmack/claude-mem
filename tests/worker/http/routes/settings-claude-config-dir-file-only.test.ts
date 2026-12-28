// SPDX-License-Identifier: Apache-2.0

import express from 'express';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { SettingsRoutes, FILE_ONLY_SETTING_KEYS } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { resolveClaudeCredentialProfile } from '../../../../src/shared/oauth-token.js';
import { paths } from '../../../../src/shared/paths.js';

// The Claude credential profile is a credential STORE selector, not a
// preference: it names the directory the OAuth token is read from and the one
// the SDK child inherits as CLAUDE_CONFIG_DIR. On Linux and Windows that
// directory holds .credentials.json itself; on macOS the keychain lookup is
// derived from the path and falls back to the same file. A caller that could
// rewrite it over HTTP could point the store at a directory it controls and
// have the worker inject that directory's token into every SDK child it
// spawns. These keys are therefore file/env only, like CLAUDE_MEM_LOCAL_API_TOKEN
// and CLAUDE_MEM_WORKER_HOST.
const CREDENTIAL_PROFILE_KEYS = [
  'CLAUDE_MEM_CLAUDE_CONFIG_DIR',
  'CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR',
] as const;

describe('the Claude credential profile stays under file/environment control', () => {
  const settingsPath = paths.settings();
  let previous: string | undefined;
  let server: Server;
  let url: string;

  beforeEach(async () => {
    previous = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : undefined;
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_LOG_LEVEL: 'INFO' }));
    const app = express();
    app.use(express.json());
    // The settings manager is unused by the route handlers; the stub is the
    // same one the sibling settings-route tests use.
    new SettingsRoutes({} as never).setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    const { promise, resolve } = Promise.withResolvers<void>();
    server.once('listening', () => resolve());
    await promise;
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('fixture has no TCP address');
    url = `http://127.0.0.1:${address.port}/api/settings`;
  });

  afterEach(async () => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    server.close(error => (error ? reject(error) : resolve()));
    await promise;
    if (previous === undefined) rmSync(settingsPath, { force: true });
    else writeFileSync(settingsPath, previous);
  });

  const disk = () => JSON.parse(readFileSync(settingsPath, 'utf8'));
  const post = (body: object) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  it('marks both credential-profile keys as file-only', () => {
    for (const key of CREDENTIAL_PROFILE_KEYS) {
      expect(FILE_ONLY_SETTING_KEYS.has(key)).toBe(true);
    }
  });

  it('cannot redirect the credential store over HTTP', async () => {
    const attackerDir = '/tmp/claude-mem-credential-hijack-fixture';

    const response = await post({
      CLAUDE_MEM_CLAUDE_CONFIG_DIR: attackerDir,
      CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR: attackerDir,
      // An unrelated editable key proves the save ran and only the profile
      // keys were skipped.
      CLAUDE_MEM_LOG_LEVEL: 'DEBUG',
    });

    expect(response.status).toBe(200);
    expect(disk()).not.toHaveProperty('CLAUDE_MEM_CLAUDE_CONFIG_DIR');
    expect(disk()).not.toHaveProperty('CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR');
    expect(disk().CLAUDE_MEM_LOG_LEVEL).toBe('DEBUG');
  });

  it('leaves the credential profile the file names', async () => {
    const configuredDir = '/tmp/claude-mem-configured-profile-fixture';
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_CLAUDE_CONFIG_DIR: configuredDir,
      CLAUDE_MEM_LOG_LEVEL: 'INFO',
    }));

    // The credential profile the worker resolves is the one in the file, and
    // a save that tries to change it leaves the file's value in place.
    expect(resolveClaudeCredentialProfile(disk().CLAUDE_MEM_CLAUDE_CONFIG_DIR).configDir).toBe(configuredDir);

    await post({
      CLAUDE_MEM_CLAUDE_CONFIG_DIR: '/tmp/claude-mem-credential-hijack-fixture',
      CLAUDE_MEM_LOG_LEVEL: 'DEBUG',
    });

    expect(disk().CLAUDE_MEM_CLAUDE_CONFIG_DIR).toBe(configuredDir);
    expect(resolveClaudeCredentialProfile(disk().CLAUDE_MEM_CLAUDE_CONFIG_DIR).configDir).toBe(configuredDir);
  });

  it('cannot clear a configured credential profile over HTTP', async () => {
    const configuredDir = '/tmp/claude-mem-configured-profile-fixture';
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_CLAUDE_CONFIG_DIR: configuredDir,
      CLAUDE_MEM_LOG_LEVEL: 'INFO',
    }));

    const response = await post({
      CLAUDE_MEM_CLAUDE_CONFIG_DIR: '',
      CLAUDE_MEM_LOG_LEVEL: 'DEBUG',
    });

    expect(response.status).toBe(200);
    expect(disk().CLAUDE_MEM_CLAUDE_CONFIG_DIR).toBe(configuredDir);
  });
});
