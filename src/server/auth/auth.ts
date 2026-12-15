// SPDX-License-Identifier: Apache-2.0

import type { Database } from 'bun:sqlite';
import { betterAuth } from 'better-auth';
import { apiKey } from '@better-auth/api-key';
import { organization } from 'better-auth/plugins';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { DATA_DIR, ensurePrivateDir } from '../../shared/paths.js';
import { writeTextFileAtomic } from '../../shared/atomic-json.js';

/** Minimum length for an env-provided better-auth secret to be trusted as-is. */
export const MIN_SERVER_AUTH_SECRET_LENGTH = 32;

function defaultAuthSecretPath(): string {
  return join(DATA_DIR, '.server-auth-secret');
}

/**
 * The better-auth signing secret. A strong `BETTER_AUTH_SECRET` from the
 * environment wins (container deployments); otherwise a per-install secret is
 * minted once into an owner-only file beside the data dir and reused, so
 * session cookies survive restarts and are never signed with an ephemeral or
 * low-entropy fallback. A weak env value is ignored rather than trusted —
 * better-auth warns on low entropy, and a short operator secret silently
 * downgrades cookie signing exactly when it was meant to pin it.
 */
export function resolveServerAuthSecret(
  secretPath: string = defaultAuthSecretPath(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromEnv = env.BETTER_AUTH_SECRET?.trim() ?? '';
  if (fromEnv.length >= MIN_SERVER_AUTH_SECRET_LENGTH) return fromEnv;

  if (existsSync(secretPath)) {
    const persisted = readFileSync(secretPath, 'utf-8').trim();
    if (persisted.length >= MIN_SERVER_AUTH_SECRET_LENGTH) return persisted;
  }
  const minted = randomBytes(32).toString('hex');
  mkdirSync(dirname(secretPath), { recursive: true, mode: 0o700 });
  writeTextFileAtomic(secretPath, `${minted}\n`, { mode: 0o600 });
  return minted;
}

export function createAuth(database: Database, secret: string = resolveServerAuthSecret()) {
  ensurePrivateDir(DATA_DIR);
  return betterAuth({
    database,
    secret,
    baseURL: process.env.BETTER_AUTH_URL ?? process.env.CLAUDE_MEM_SERVER_URL ?? SettingsDefaultsManager.get('CLAUDE_MEM_SERVER_URL'),
    basePath: '/api/auth',
    plugins: [
      apiKey(),
      organization({
        teams: {
          enabled: true,
        },
      }),
    ],
  });
}
