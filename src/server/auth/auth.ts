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
import { logger } from '../../utils/logger.js';

/** Minimum length for an env-provided secret: better-auth's own warning threshold. */
export const MIN_SERVER_AUTH_SECRET_LENGTH = 32;

function defaultAuthSecretPath(): string {
  return join(DATA_DIR, '.server-auth-secret');
}

/**
 * The better-auth signing secret. Without one, better-auth falls back to its
 * public, hard-coded default secret, so anyone could forge session cookies.
 *
 * A strong `BETTER_AUTH_SECRET` (or `AUTH_SECRET`, which better-auth also
 * reads) from the environment wins, for container deployments. Otherwise a
 * per-install secret is minted once into an owner-only file in the data dir
 * and reused, so sessions survive restarts. A weak env value is not used: it
 * is reported in the log and the persisted secret signs instead.
 */
export function resolveServerAuthSecret(
  secretPath: string = defaultAuthSecretPath(),
  env: NodeJS.ProcessEnv = process.env,
): string {
  // Same precedence as better-auth's own lookup: BETTER_AUTH_SECRET, then AUTH_SECRET.
  const envName = env.BETTER_AUTH_SECRET?.trim() ? 'BETTER_AUTH_SECRET' : env.AUTH_SECRET?.trim() ? 'AUTH_SECRET' : null;
  if (envName) {
    const fromEnv = env[envName]!.trim();
    if (fromEnv.length >= MIN_SERVER_AUTH_SECRET_LENGTH) return fromEnv;
    logger.warn('SECURITY', `${envName} is shorter than ${MIN_SERVER_AUTH_SECRET_LENGTH} characters, so it is not used to sign sessions; using the per-install secret instead. Set a random value of at least ${MIN_SERVER_AUTH_SECRET_LENGTH} characters (openssl rand -base64 32) to choose the secret yourself.`, { secretFile: secretPath });
  }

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
