// SPDX-License-Identifier: Apache-2.0
//
// createAuth built better-auth with no secret, so with no env value set
// better-auth signed session cookies with its public, hard-coded default
// secret. The secret now resolves from BETTER_AUTH_SECRET (or AUTH_SECRET)
// when strong enough, else a persisted per-install file (mode 0600) minted
// once and reused.

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createAuth, resolveServerAuthSecret } from '../../src/server/auth/auth.js';
import { logger } from '../../src/utils/logger.js';

describe('resolveServerAuthSecret', () => {
  let dir: string;
  let file: string;
  const env: NodeJS.ProcessEnv = {};

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cm-auth-secret-'));
    file = join(dir, 'auth-secret');
    delete env.BETTER_AUTH_SECRET;
    delete env.AUTH_SECRET;
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('uses a strong BETTER_AUTH_SECRET from the environment verbatim', () => {
    env.BETTER_AUTH_SECRET = 'e'.repeat(48);
    expect(resolveServerAuthSecret(file, env)).toBe('e'.repeat(48));
    expect(existsSync(file)).toBe(false);
  });

  it('ignores a weak env secret and falls back to the persisted file', () => {
    env.BETTER_AUTH_SECRET = 'too-short';
    const secret = resolveServerAuthSecret(file, env);
    expect(secret.length).toBeGreaterThanOrEqual(32);
    expect(secret).not.toBe('too-short');
    expect(existsSync(file)).toBe(true);
  });

  it('uses a strong AUTH_SECRET when BETTER_AUTH_SECRET is unset, as better-auth itself does', () => {
    env.AUTH_SECRET = 'a'.repeat(48);
    expect(resolveServerAuthSecret(file, env)).toBe('a'.repeat(48));
    expect(existsSync(file)).toBe(false);
  });

  it('reports a weak env secret in the log instead of ignoring it silently', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      env.BETTER_AUTH_SECRET = 'too-short';
      resolveServerAuthSecret(file, env);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][1])).toContain('BETTER_AUTH_SECRET');
      expect(String(warnSpy.mock.calls[0][1])).not.toContain('too-short');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('mints once and reuses the same secret across calls', () => {
    const first = resolveServerAuthSecret(file, env);
    const second = resolveServerAuthSecret(file, env);
    expect(second).toBe(first);
    expect(readFileSync(file, 'utf-8').trim()).toBe(first);
  });

  it('writes the persisted secret owner-only on POSIX', () => {
    resolveServerAuthSecret(file, env);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it('replaces a corrupted persisted file instead of failing', () => {
    writeFileSync(file, 'short');
    const secret = resolveServerAuthSecret(file, env);
    expect(secret.length).toBeGreaterThanOrEqual(32);
    expect(readFileSync(file, 'utf-8').trim()).toBe(secret);
  });
});

describe('createAuth secret wiring', () => {
  it('passes a resolved secret to better-auth options', () => {
    const db = new Database(':memory:');
    try {
      const auth = createAuth(db, 's'.repeat(48));
      expect((auth.options as { secret?: string }).secret).toBe('s'.repeat(48));
    } finally {
      db.close();
    }
  });
});
